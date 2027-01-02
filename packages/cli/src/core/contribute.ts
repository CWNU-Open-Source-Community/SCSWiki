import { setTimeout as sleep } from 'node:timers/promises';
import {
  ROUTES,
  attachmentResponseSchema,
  catalogCoursesResponseSchema,
  courseMaterialPayloadSchema,
  createAttachmentResponseSchema,
  deleteAttachmentResponseSchema,
  draftPayloadSchema,
  submissionResponseSchema,
  submissionsResponseSchema,
  uploadPolicy,
  type Attachment,
  type AttachmentRejectCode,
  type SubmissionDetail,
} from '@scswiki/shared';
import type { z } from 'zod';
import { type Api, CliError } from './api';
import { checkUnchanged, localPaths, openFile, putFile, type LocalFile } from './files';
import { validate, type Warning } from './validate';

const UPLOAD_WINDOW_MS = 45_000;
const SCAN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_STORED_JOBS = 200;

export type AttachmentState = 'uploading' | 'scanning' | 'ready' | 'rejected' | 'failed';

export type UploadAttachmentInput = {
  submissionId?: string;
  filePath?: string;
  attachmentId?: string;
  replaceAttachmentId?: string;
};

export type UploadAttachmentResult = {
  attachmentId: string;
  state: AttachmentState;
  fileName: string;
  sizeBytes: number;
  rejectCode: AttachmentRejectCode | null;
};

export type ContributeOptions = {
  submissionId?: string;
  lockVersion?: number;
  payload?: Record<string, unknown>;
  creditMode?: 'public' | 'anonymous';
  submit?: boolean;
  confirmPrivacy?: boolean;
  confirmLicense?: boolean;
  confirmDelete?: (names: string[], deleteFirst: boolean) => Promise<boolean>;
  confirmSubmit?: (draft: SubmissionDetail, warnings: Warning[]) => Promise<boolean>;
};

export type ContributeResult = {
  submissionId: string;
  status: SubmissionDetail['status'];
  title: string;
  lockVersion: number;
  reviewUrl: string;
  warnings: Warning[];
  removedAttachments: string[];
};

const REJECT_CODE_MESSAGES: Record<AttachmentRejectCode, string> = {
  type_mismatch: '文件实际格式与扩展名不符，请检查文件是否被重命名。',
  hash_mismatch: '文件上传完整性校验未通过，请重新上传。',
  archive_encrypted: '不支持带密码的加密压缩包，请移除密码后再上传。',
  archive_too_many_entries: '压缩包内文件数量超过上限（最多 5,000 个）。',
  archive_too_large: '压缩包解压后总体积超过上限（最大 500 MB）。',
  archive_ratio: '压缩比异常，未通过安全检查。',
  archive_path: '压缩包内包含不安全的相对路径或符号链接。',
  archive_forbidden_file: '压缩包内包含禁止上传的可执行程序文件。',
  archive_nested: '不支持多层嵌套压缩包，请整理为单层 ZIP 后再上传。',
  malware: '安全扫描未通过，检测到潜在风险内容。',
  corrupt: '文件已损坏或无法正常解析，请核对原文件后重试。',
};

type PresignedAttachment = z.infer<typeof createAttachmentResponseSchema>;

type UploadJob = {
  attachment: Attachment;
  state: AttachmentState;
  done: boolean;
  /** The file has arrived. From here on only the server's scan decides the state. */
  uploaded: boolean;
  /** Name of the old file, if a limit forced its deletion before this upload. */
  deletedFirst?: string;
  deleteAfterReadyId?: string;
  error?: string;
  activeIds: Set<string>;
  settled: Promise<void>;
  snapshot: () => UploadAttachmentResult;
};

const jobs = new Map<string, UploadJob>();

function reviewUrl(id: string): string {
  return `https://scswiki.com/account/contribution?id=${id}`;
}

function formatTicketCode(id: string): string {
  const suffix =
    id
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(-6) || '000000';
  return `#SUB-${suffix}`;
}

async function detectOpenChangesRequestedWarning(
  api: Api,
  excludeSubmissionId: string,
): Promise<Warning | null> {
  try {
    const res = await api.request(ROUTES.submissions, submissionsResponseSchema, {
      query: { status: 'changes_requested', limit: 5 },
    });
    const items = res.items.filter(
      (item) => item.status === 'changes_requested' && item.id !== excludeSubmissionId,
    );
    if (items.length === 0) return null;

    if (api.client === 'mcp') {
      const summary = items
        .map(
          (item) =>
            `${formatTicketCode(item.id)}（submissionId: ${item.id}, lockVersion: ${item.lockVersion}，《${item.title}》）`,
        )
        .join('；');
      return {
        code: 'open_changes_requested',
        message: `检测到当前账号已有待修改重交的退回工单：${summary}。若本次是为了按审核意见修改原稿，请先调用 scswiki_list_my_submissions 读取该 submissionId 的审核意见与最新 lockVersion，并调用 scswiki_revise_submission 在原工单上修改重交，无需新建投稿。`,
      };
    }

    const summary = items
      .map((item) => `${formatTicketCode(item.id)}（${item.id}，《${item.title}》）`)
      .join('；');
    const firstId = items[0]!.id;
    return {
      code: 'open_changes_requested',
      message: `检测到你有待修改重交的退回工单：${summary}。若本次是为了按审核意见修改原稿，请直接在原工单上执行 scswiki revise ${firstId} --file <json>（可先用 scswiki submissions --id ${firstId} 查看审核意见），无需新建投稿。`,
    };
  } catch {
    return null;
  }
}

function statusToState(status: Attachment['status']): AttachmentState {
  switch (status) {
    case 'pending_upload':
      return 'uploading';
    case 'uploaded':
    case 'scanning':
      return 'scanning';
    case 'quarantined':
    case 'promoting':
    case 'public':
      return 'ready';
    case 'rejected':
      return 'rejected';
    case 'expired':
    case 'deleted':
      return 'failed';
  }
}

function isTerminalState(state: AttachmentState): boolean {
  return state === 'ready' || state === 'rejected' || state === 'failed';
}

function snapshotOf(attachment: Attachment, state: AttachmentState): UploadAttachmentResult {
  return {
    attachmentId: attachment.id,
    state,
    fileName: attachment.fileName,
    sizeBytes: attachment.sizeBytes,
    rejectCode: attachment.rejectCode,
  };
}

function isUploadActive(attachmentId: string): boolean {
  const job = jobs.get(attachmentId);
  return Boolean(job && !job.done && job.activeIds.has(attachmentId));
}

function rememberJob(id: string, job: UploadJob) {
  jobs.set(id, job);
  if (jobs.size <= MAX_STORED_JOBS) return;
  for (const [key, entry] of jobs) {
    if (entry.done) jobs.delete(key);
    if (jobs.size <= MAX_STORED_JOBS) break;
  }
}

function rejectedAttachmentError(attachment: Attachment): CliError {
  const detail = attachment.rejectCode
    ? `${REJECT_CODE_MESSAGES[attachment.rejectCode]}（${attachment.rejectCode}）`
    : '文件未通过云端安全检查，请检查格式后重试。';
  return new CliError(
    attachment.rejectCode ?? 'file_rejected',
    `附件 ${attachment.fileName} 未通过安全扫描：${detail}`,
    4,
    {
      attachmentId: attachment.id,
      fileName: attachment.fileName,
      rejectCode: attachment.rejectCode,
    },
  );
}

function validationCliError(check: Awaited<ReturnType<typeof validate>>): CliError {
  const primary = check.issues.find((item) => item.code !== 'validation_failed') ??
    check.issues[0] ?? {
      code: 'validation_failed',
      message: '稿件未通过检查。',
    };
  return new CliError(primary.code, primary.message, 4, check);
}

async function deleteAttachmentSafe(api: Api, attachmentId: string): Promise<void> {
  try {
    await api.request(ROUTES.attachment(attachmentId), deleteAttachmentResponseSchema, {
      method: 'DELETE',
    });
  } catch (error) {
    if (error instanceof CliError && error.code === 'not_found') return;
    throw error;
  }
}

async function throwAttachmentLimit(
  api: Api,
  submissionId: string,
  requestId?: string,
  fallback?: Attachment[],
): Promise<never> {
  let current = fallback;
  if (!current) {
    try {
      const detail = await api.request(ROUTES.submission(submissionId), submissionResponseSchema);
      current = detail.attachments;
    } catch {
      current = [];
    }
  }
  const attachments = current.map(({ id, fileName, sizeBytes, status }) => ({
    id,
    fileName,
    sizeBytes,
    status,
  }));
  const summary = attachments.length
    ? attachments
        .map((item) => `${item.id}（${item.fileName}，${item.sizeBytes} 字节，${item.status}）`)
        .join('；')
    : '无';
  const hint = api.client === 'mcp' ? '如需替换旧文件，请传入 replaceAttachmentId。' : '';
  throw new CliError(
    'attachment_limit',
    `附件数量或总体积已达单次投稿上限（最多 ${uploadPolicy.maxFilesPerSubmission} 个文件、总计 150 MiB）。当前已关联附件：${summary}。${hint}`,
    5,
    { attachments },
    requestId,
  );
}

async function createPresigned(
  api: Api,
  submissionId: string,
  file: LocalFile,
): Promise<PresignedAttachment> {
  await checkUnchanged(file);
  try {
    return await api.request(ROUTES.attachments, createAttachmentResponseSchema, {
      method: 'POST',
      body: {
        submissionId,
        fileName: file.info.fileName,
        sizeBytes: file.info.sizeBytes,
        mime: file.info.mime,
        sha256: file.info.sha256,
      },
    });
  } catch (error) {
    if (error instanceof CliError && error.code === 'attachment_limit') {
      await throwAttachmentLimit(api, submissionId, error.requestId);
    }
    throw error;
  }
}

async function uploadWithRetry(
  api: Api,
  submissionId: string,
  file: LocalFile,
  initial: PresignedAttachment,
  onRenewed?: (next: Attachment, previousId: string) => void,
): Promise<Attachment> {
  let current = initial;
  let retried = false;
  for (;;) {
    try {
      await putFile(api, file, current.upload);
      const { attachment } = await api.request(
        ROUTES.attachmentComplete(current.attachment.id),
        attachmentResponseSchema,
        { method: 'POST', body: {} },
      );
      return attachment;
    } catch (error) {
      api.signal.throwIfAborted();
      if (
        !retried &&
        error instanceof CliError &&
        (error.code === 'upload_expired' || error.code === 'upload_missing')
      ) {
        retried = true;
        const previousId = current.attachment.id;
        await deleteAttachmentSafe(api, previousId);
        current = await createPresigned(api, submissionId, file);
        onRenewed?.(current.attachment, previousId);
        continue;
      }
      throw error;
    }
  }
}

async function pollAttachmentWindow(
  api: Api,
  initial: Attachment,
  timeoutMs: number,
  onUpdate?: (attachment: Attachment) => void,
): Promise<{ attachment: Attachment; timedOut: boolean }> {
  let current = initial;
  if (isTerminalState(statusToState(current.status))) {
    return { attachment: current, timedOut: false };
  }
  const deadline = Date.now() + timeoutMs;
  let delayMs = 2000;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { attachment: current, timedOut: true };
    await sleep(Math.min(delayMs, remaining), undefined, { signal: api.signal });
    delayMs = Math.min(5000, delayMs + 1000);
    const { attachment } = await api.request(
      ROUTES.attachment(current.id),
      attachmentResponseSchema,
    );
    current = attachment;
    onUpdate?.(current);
    if (isTerminalState(statusToState(current.status))) {
      return { attachment: current, timedOut: false };
    }
  }
}

async function pollAttachmentForCli(api: Api, initial: Attachment): Promise<Attachment> {
  let current = initial;
  if (current.status === 'pending_upload') {
    const fetched = await api.request(ROUTES.attachment(current.id), attachmentResponseSchema);
    current = fetched.attachment;
  }
  const { attachment, timedOut } = await pollAttachmentWindow(api, current, SCAN_TIMEOUT_MS);
  if (attachment.status === 'quarantined') return attachment;
  if (attachment.status === 'rejected') throw rejectedAttachmentError(attachment);
  if (timedOut) {
    throw new CliError(
      'attachments_not_ready',
      `附件 ${attachment.fileName} 安全扫描超时（已等待 5 分钟），请稍后重试。`,
      5,
    );
  }
  throw new CliError(
    'upload_expired',
    `附件 ${attachment.fileName} 已过期或被移除，请重新上传。`,
    5,
  );
}

async function waitForJob(job: UploadJob, windowMs: number, signal: AbortSignal): Promise<void> {
  if (job.done) return;
  signal.throwIfAborted();
  const timer = new AbortController();
  const waitSignal = AbortSignal.any([signal, timer.signal]);
  try {
    await Promise.race([
      job.settled,
      sleep(windowMs, undefined, { signal: waitSignal }).catch((err) => {
        if (signal.aborted) throw err;
      }),
    ]);
  } finally {
    timer.abort();
  }
}

function startBackgroundJob(
  api: Api,
  submissionId: string,
  file: LocalFile,
  initial: PresignedAttachment,
  replaced: Pick<UploadJob, 'deletedFirst' | 'deleteAfterReadyId'>,
): UploadJob {
  const activeIds = new Set<string>([initial.attachment.id]);
  const job: UploadJob = {
    attachment: initial.attachment,
    state: statusToState(initial.attachment.status),
    done: false,
    uploaded: false,
    ...replaced,
    activeIds,
    settled: Promise.resolve(),
    snapshot() {
      return snapshotOf(this.attachment, this.state);
    },
  };
  rememberJob(initial.attachment.id, job);

  job.settled = (async () => {
    try {
      job.attachment = await uploadWithRetry(
        api,
        submissionId,
        file,
        initial,
        (next, previousId) => {
          activeIds.delete(previousId);
          activeIds.add(next.id);
          job.attachment = next;
          job.state = statusToState(next.status);
          rememberJob(next.id, job);
        },
      );
      job.uploaded = true;
    } catch (error) {
      job.state = 'failed';
      job.error = error instanceof CliError ? error.message : undefined;
      job.done = true;
      activeIds.clear();
      return;
    } finally {
      await file.handle.close().catch(() => {});
    }
    await watchScan(api, job);
  })();

  return job;
}

// Runs again when the agent asks after a failed status request or a scan that took too long:
// neither says anything about the file itself.
async function watchScan(api: Api, job: UploadJob): Promise<void> {
  job.done = false;
  job.error = undefined;
  job.state = statusToState(job.attachment.status);
  try {
    const { attachment } = await pollAttachmentWindow(
      api,
      job.attachment,
      SCAN_TIMEOUT_MS,
      (updated) => {
        job.attachment = updated;
      },
    );
    if (attachment.status === 'quarantined' && job.deleteAfterReadyId) {
      // Reconciliation before submitting removes the old file if this request fails.
      await deleteAttachmentSafe(api, job.deleteAfterReadyId).catch(() => {});
      job.deleteAfterReadyId = undefined;
    }
    job.state = statusToState(attachment.status);
  } catch (error) {
    job.state = 'failed';
    job.error = error instanceof CliError ? error.message : undefined;
  } finally {
    job.done = true;
    job.activeIds.clear();
  }
}

/** What the fixed result fields of scswiki_upload_attachment cannot say. */
export function uploadHint({ attachmentId, state }: UploadAttachmentResult): string | undefined {
  const job = jobs.get(attachmentId);
  if (!job || state === 'ready') return;
  const hints: string[] = [];
  if (state === 'failed') {
    hints.push(
      (job.error ?? '文件未能就绪。') +
        (job.uploaded && !['expired', 'deleted'].includes(job.attachment.status)
          ? '文件已上传，请用同一 attachmentId 再次查询。'
          : '请用 submissionId 和 filePath 重新上传。'),
    );
  }
  if (job.deletedFirst) hints.push(deletedFirstMessage(job.deletedFirst));
  return hints.join('') || undefined;
}

function deletedFirstMessage(name: string) {
  return `因文件数量或容量上限，旧文件 ${name} 已在上传前删除。若新文件上传失败，旧文件不会恢复。`;
}

export async function uploadAttachment(
  api: Api,
  input: UploadAttachmentInput,
  allowDirs?: string[],
): Promise<UploadAttachmentResult> {
  if (input.attachmentId) {
    const existing = jobs.get(input.attachmentId);
    if (existing) {
      if (existing.done && existing.uploaded && ['scanning', 'failed'].includes(existing.state))
        existing.settled = watchScan(api, existing);
      await waitForJob(existing, UPLOAD_WINDOW_MS, api.signal);
      return existing.snapshot();
    }
    const { attachment: initial } = await api.request(
      ROUTES.attachment(input.attachmentId),
      attachmentResponseSchema,
    );
    const { attachment } = await pollAttachmentWindow(api, initial, UPLOAD_WINDOW_MS);
    return snapshotOf(attachment, statusToState(attachment.status));
  }

  const { submissionId, filePath, replaceAttachmentId } = input;
  if (!submissionId || !filePath) {
    throw new CliError(
      'validation_failed',
      '开始上传请传 submissionId 和 filePath，替换时可加 replaceAttachmentId。',
      4,
    );
  }

  // Rule 2: Always run the full local file check before touching any existing attachment.
  const file = await openFile(filePath, api.signal, allowDirs);
  let handedOff = false;
  try {
    const sub = await api.request(ROUTES.submission(submissionId), submissionResponseSchema);
    if (sub.type !== 'course_material' || !['draft', 'changes_requested'].includes(sub.status)) {
      throw new CliError('invalid_state', '只能向草稿或待修改的课程资料投稿上传附件。', 5);
    }
    if (replaceAttachmentId && !sub.attachments.some((item) => item.id === replaceAttachmentId)) {
      throw new CliError('not_found', '未在该投稿中找到要替换的旧附件。', 5);
    }

    // Rule 1: Clean up orphaned pending_upload entries of the same fileName and sizeBytes.
    const orphans = sub.attachments.filter(
      (item) =>
        item.status === 'pending_upload' &&
        item.fileName === file.info.fileName &&
        item.sizeBytes === file.info.sizeBytes &&
        !isUploadActive(item.id),
    );
    for (const orphan of orphans) {
      await deleteAttachmentSafe(api, orphan.id);
    }
    const orphanIds = new Set(orphans.map((item) => item.id));
    const remaining = sub.attachments.filter((item) => !orphanIds.has(item.id));
    const replaceId =
      replaceAttachmentId && !orphanIds.has(replaceAttachmentId) ? replaceAttachmentId : undefined;

    // Rule 2 & Rule 4: Capacity check before deleting or creating anything.
    const afterReplace = replaceId ? remaining.filter((item) => item.id !== replaceId) : remaining;
    const finalCount = afterReplace.length + 1;
    const finalBytes =
      afterReplace.reduce((sum, item) => sum + item.sizeBytes, 0) + file.info.sizeBytes;
    if (
      finalCount > uploadPolicy.maxFilesPerSubmission ||
      finalBytes > uploadPolicy.maxBytesPerSubmission
    ) {
      await throwAttachmentLimit(api, sub.id, undefined, remaining);
    }

    let deleteAfterReadyId: string | undefined;
    let deletedFirst: string | undefined;
    if (replaceId) {
      const bothCount = remaining.length + 1;
      const bothBytes =
        remaining.reduce((sum, item) => sum + item.sizeBytes, 0) + file.info.sizeBytes;
      const exceedsLimit =
        bothCount > uploadPolicy.maxFilesPerSubmission ||
        bothBytes > uploadPolicy.maxBytesPerSubmission;
      if (exceedsLimit) {
        await deleteAttachmentSafe(api, replaceId);
        deletedFirst = remaining.find((item) => item.id === replaceId)?.fileName;
      } else {
        deleteAfterReadyId = replaceId;
      }
    }

    const initial = await createPresigned(api, sub.id, file).catch((error) => {
      if (!deletedFirst || !(error instanceof CliError)) throw error;
      const { code, message, exit, details, requestId } = error;
      const text = message + deletedFirstMessage(deletedFirst);
      throw new CliError(code, text, exit, details, requestId);
    });
    handedOff = true;
    const job = startBackgroundJob(api, sub.id, file, initial, {
      deletedFirst,
      deleteAfterReadyId,
    });
    await waitForJob(job, UPLOAD_WINDOW_MS, api.signal);
    return job.snapshot();
  } finally {
    if (!handedOff) await file.handle.close().catch(() => {});
  }
}

async function validateCourseMaterialDraft(
  api: Api,
  payload: Record<string, unknown>,
): Promise<Warning[]> {
  if (
    typeof payload.courseKey !== 'string' ||
    payload.courseKey.length > 48 ||
    !/^(?:c|[a-z0-9]+(?:-[a-z0-9]+)*)$/.test(payload.courseKey)
  ) {
    throw new CliError('validation_failed', '课程资料草稿必须提供有效的 courseKey。', 4);
  }
  const hasCompleteMetadata =
    payload.category !== undefined &&
    payload.title !== undefined &&
    payload.description !== undefined &&
    payload.rights !== undefined;
  if (hasCompleteMetadata) {
    const check = await validate(api, 'course_material', {
      ...payload,
      files: [{ attachmentId: '00000000-0000-4000-8000-000000000000', title: '草稿校验占位' }],
    });
    if (!check.ok) throw validationCliError(check);
    return check.warnings;
  }

  const { items } = await api.request(ROUTES.catalogCourses, catalogCoursesResponseSchema);
  const course = items.find((item) => item.courseKey === payload.courseKey);
  if (!course) throw new CliError('course_not_found', '课程不存在，请重新选择课程。', 4);
  if (payload.category !== undefined) {
    if (typeof payload.category !== 'string') {
      throw new CliError('validation_failed', '资料分类格式不正确。', 4);
    }
    const category = course.categories.find((item) => item.title === payload.category);
    if (!category) throw new CliError('category_not_found', '该课程没有这个资料分类。', 4);
    if (typeof payload.title === 'string' && category.resources.includes(payload.title)) {
      throw new CliError('target_exists', '相同分类下已有同名资料。', 4);
    }
  }
  return [];
}

async function closeOpenedFiles(files: Map<number, LocalFile>): Promise<void> {
  const handles = [...files.values()];
  files.clear();
  await Promise.all(handles.map((file) => file.handle.close().catch(() => {})));
}

async function uploadCliFile(
  api: Api,
  submissionId: string,
  openedFiles: Map<number, LocalFile>,
  index: number,
  file: LocalFile,
): Promise<Attachment> {
  try {
    const initial = await createPresigned(api, submissionId, file);
    return await uploadWithRetry(api, submissionId, file, initial);
  } finally {
    openedFiles.delete(index);
    await file.handle.close().catch(() => {});
  }
}

export async function contribute(api: Api, options: ContributeOptions): Promise<ContributeResult> {
  const wantSubmit = Boolean(options.submit);
  const removedAttachments: string[] = [];
  let warnings: Warning[] = [];
  const openedFiles = new Map<number, LocalFile>();
  // Set while uploads or scans can fail and leave a stored draft behind.
  let unfinished: SubmissionDetail | undefined;

  try {
    let normalizedPayload: Record<string, unknown> | undefined;
    let payloadValidated = false;

    if (options.payload !== undefined) {
      const parsedDraft = draftPayloadSchema.safeParse(options.payload);
      if (!parsedDraft.success) {
        throw new CliError('validation_failed', '稿件缺少有效的投稿类型（type）。', 4);
      }
      const { type } = parsedDraft.data;
      if (
        api.client === 'mcp' &&
        !options.submissionId &&
        type === 'course_material' &&
        wantSubmit
      ) {
        throw new CliError(
          'attachments_required',
          '课程资料必须先保存草稿并调用 scswiki_upload_attachment 上传文件后再提交。',
          4,
        );
      }

      const extracted = localPaths(api, options.payload);
      normalizedPayload = extracted.payload;
      for (const [index, filePath] of extracted.paths) {
        openedFiles.set(index, await openFile(filePath, api.signal));
      }

      const isMcpMaterialDraft =
        api.client === 'mcp' &&
        type === 'course_material' &&
        !wantSubmit &&
        (!Array.isArray(normalizedPayload.files) || normalizedPayload.files.length === 0);

      if (isMcpMaterialDraft) {
        warnings = await validateCourseMaterialDraft(api, normalizedPayload);
      } else {
        if (
          type === 'course_material' &&
          (!Array.isArray(normalizedPayload.files) || normalizedPayload.files.length === 0)
        ) {
          throw new CliError(
            'attachments_required',
            '请先上传并在 files 中填写至少一个资料文件。',
            4,
          );
        }
        const newBytes = [...openedFiles.values()].reduce(
          (sum, file) => sum + file.info.sizeBytes,
          0,
        );
        if (newBytes > uploadPolicy.maxBytesPerSubmission) {
          throw new CliError('attachment_limit', '资料文件总大小不能超过 150 MiB。', 4);
        }
        const check = await validate(api, type, normalizedPayload);
        if (!check.ok) throw validationCliError(check);
        warnings = check.warnings;
        payloadValidated = true;
      }
    }

    let draft: SubmissionDetail;

    if (
      api.client === 'cli' &&
      normalizedPayload !== undefined &&
      normalizedPayload.type === 'course_material'
    ) {
      const parsed = courseMaterialPayloadSchema.parse(normalizedPayload);
      const newBytes = [...openedFiles.values()].reduce(
        (sum, file) => sum + file.info.sizeBytes,
        0,
      );

      if (!options.submissionId) {
        if (parsed.files.some((_, index) => !openedFiles.has(index))) {
          throw new CliError(
            'validation_failed',
            '新建课程资料投稿请用 path 或 --attach 指定本地文件。',
            4,
          );
        }
        draft = await api.request(ROUTES.submissions, submissionResponseSchema, {
          method: 'POST',
          body: {
            ...(options.creditMode ? { creditMode: options.creditMode } : {}),
            payload: { type: 'course_material', courseKey: parsed.courseKey },
          },
        });
        unfinished = draft;

        const uploads: Attachment[] = [];
        for (const [index, file] of [...openedFiles.entries()]) {
          const uploaded = await uploadCliFile(api, draft.id, openedFiles, index, file);
          parsed.files[index].attachmentId = uploaded.id;
          uploads.push(uploaded);
        }

        // Store the whole draft before the scan, which can take minutes or reject a file.
        draft = await api.request(ROUTES.submission(draft.id), submissionResponseSchema, {
          method: 'PATCH',
          body: {
            lockVersion: draft.lockVersion,
            ...(options.creditMode ? { creditMode: options.creditMode } : {}),
            payload: parsed,
          },
        });
        unfinished = draft;
        for (const uploaded of uploads) await pollAttachmentForCli(api, uploaded);
      } else {
        draft = await api.request(
          ROUTES.submission(options.submissionId),
          submissionResponseSchema,
        );
        if (draft.type !== 'course_material') {
          throw new CliError('validation_failed', '稿件类型与原稿不一致。', 4);
        }
        if (!['draft', 'changes_requested'].includes(draft.status)) {
          throw new CliError('invalid_state', '只能修改草稿或被要求修改的投稿。', 5);
        }
        if (options.lockVersion !== undefined && draft.lockVersion !== options.lockVersion) {
          throw new CliError('version_conflict', '稿件版本已变化，请重新运行命令。', 5);
        }

        const keptIds = parsed.files
          .filter((_, index) => !openedFiles.has(index))
          .map((item) => item.attachmentId);
        if (new Set(keptIds).size !== keptIds.length) {
          throw new CliError('validation_failed', 'files 中包含重复的 attachmentId。', 4);
        }

        let keptBytes = 0;
        const keptAttachments: Attachment[] = [];
        for (const id of keptIds) {
          const found = draft.attachments.find((item) => item.id === id);
          if (!found) {
            throw new CliError('not_found', `未在当前投稿中找到附件 ${id}。`, 5);
          }
          if (found.status === 'rejected') throw rejectedAttachmentError(found);
          if (found.status === 'expired' || found.status === 'deleted') {
            throw new CliError(
              'upload_expired',
              `附件 ${found.fileName} 已过期或被移除，请重新上传。`,
              5,
            );
          }
          keptBytes += found.sizeBytes;
          keptAttachments.push(found);
        }

        if (
          keptIds.length + openedFiles.size > uploadPolicy.maxFilesPerSubmission ||
          keptBytes + newBytes > uploadPolicy.maxBytesPerSubmission
        ) {
          await throwAttachmentLimit(api, draft.id, undefined, draft.attachments);
        }

        const unreferenced = draft.attachments.filter((item) => !keptIds.includes(item.id));
        const orphans = unreferenced.filter(
          (item) =>
            item.status === 'pending_upload' &&
            !isUploadActive(item.id) &&
            [...openedFiles.values()].some(
              (file) =>
                file.info.fileName === item.fileName && file.info.sizeBytes === item.sizeBytes,
            ),
        );
        const orphanIds = new Set(orphans.map((item) => item.id));
        const toRemove = unreferenced.filter((item) => !orphanIds.has(item.id));
        const remainingAfterOrphans = draft.attachments.filter((item) => !orphanIds.has(item.id));
        const duringUploadCount = remainingAfterOrphans.length + openedFiles.size;
        const duringUploadBytes =
          remainingAfterOrphans.reduce((sum, item) => sum + item.sizeBytes, 0) + newBytes;
        const deleteFirst =
          toRemove.length > 0 &&
          openedFiles.size > 0 &&
          (duringUploadCount > uploadPolicy.maxFilesPerSubmission ||
            duringUploadBytes > uploadPolicy.maxBytesPerSubmission);

        if (toRemove.length > 0) {
          const confirmed = options.confirmDelete
            ? await options.confirmDelete(
                toRemove.map((item) => item.fileName),
                deleteFirst,
              )
            : false;
          if (!confirmed) {
            throw new CliError('confirmation_required', '未确认删除旧附件，未修改投稿。', 2);
          }
        }

        const removeOld = async () => {
          for (const old of toRemove) {
            await deleteAttachmentSafe(api, old.id);
            removedAttachments.push(old.fileName);
          }
        };
        unfinished = draft;
        for (const orphan of orphans) {
          await deleteAttachmentSafe(api, orphan.id);
        }
        if (deleteFirst) await removeOld();

        const pending = keptAttachments.filter((item) => item.status !== 'quarantined');
        if (openedFiles.size > 0) {
          if (draft.payload.courseKey !== parsed.courseKey) {
            draft = await api.request(ROUTES.submission(draft.id), submissionResponseSchema, {
              method: 'PATCH',
              body: {
                lockVersion: draft.lockVersion,
                payload: {
                  ...draft.payload,
                  type: 'course_material',
                  courseKey: parsed.courseKey,
                },
              },
            });
          }

          for (const [index, file] of [...openedFiles.entries()]) {
            const uploaded = await uploadCliFile(api, draft.id, openedFiles, index, file);
            parsed.files[index].attachmentId = uploaded.id;
            pending.push(uploaded);
          }
        }

        draft = await api.request(ROUTES.submission(draft.id), submissionResponseSchema, {
          method: 'PATCH',
          body: {
            lockVersion: draft.lockVersion,
            ...(options.creditMode ? { creditMode: options.creditMode } : {}),
            payload: parsed,
          },
        });
        unfinished = draft;
        for (const attachment of pending) await pollAttachmentForCli(api, attachment);
        if (!deleteFirst) await removeOld();
      }
      unfinished = undefined;
    } else if (!options.submissionId) {
      if (!normalizedPayload) {
        throw new CliError('usage', '请提供稿件内容。', 2);
      }
      draft = await api.request(ROUTES.submissions, submissionResponseSchema, {
        method: 'POST',
        body: {
          ...(options.creditMode ? { creditMode: options.creditMode } : {}),
          payload: normalizedPayload,
        },
      });
    } else {
      const current = await api.request(
        ROUTES.submission(options.submissionId),
        submissionResponseSchema,
      );
      if (!['draft', 'changes_requested'].includes(current.status)) {
        throw new CliError('invalid_state', '只能修改草稿或被要求修改的投稿。', 5);
      }
      if (options.lockVersion !== undefined && current.lockVersion !== options.lockVersion) {
        throw new CliError(
          'version_conflict',
          '稿件版本已变化，请重新读取最新稿件和 lockVersion。',
          5,
        );
      }
      if (normalizedPayload !== undefined && normalizedPayload.type !== current.type) {
        throw new CliError('validation_failed', '稿件类型与原稿不一致。', 4);
      }
      if (normalizedPayload !== undefined || options.creditMode !== undefined) {
        draft = await api.request(ROUTES.submission(current.id), submissionResponseSchema, {
          method: 'PATCH',
          body: {
            lockVersion: current.lockVersion,
            ...(options.creditMode ? { creditMode: options.creditMode } : {}),
            ...(normalizedPayload ? { payload: normalizedPayload } : {}),
          },
        });
      } else {
        draft = current;
      }
    }

    const openChangesWarning = !options.submissionId
      ? await detectOpenChangesRequestedWarning(api, draft.id)
      : null;
    if (openChangesWarning) {
      warnings = [...warnings, openChangesWarning];
    }

    if (!wantSubmit) {
      return {
        submissionId: draft.id,
        status: draft.status,
        title: draft.title,
        lockVersion: draft.lockVersion,
        reviewUrl: reviewUrl(draft.id),
        warnings,
        removedAttachments,
      };
    }

    // Rule 3: On the way to submit, read GET /submissions/:id after PATCH and verify
    // stored payload + linked quarantined attachments before deleting any unreferenced ones.
    draft = await api.request(ROUTES.submission(draft.id), submissionResponseSchema);
    if (!['draft', 'changes_requested'].includes(draft.status)) {
      throw new CliError('invalid_state', '当前状态不能提交审核。', 5);
    }
    if (
      draft.type === 'course_material' &&
      (!Array.isArray(draft.payload.files) || draft.payload.files.length === 0)
    ) {
      throw new CliError('attachments_required', '请先上传并在 files 中填写至少一个资料文件。', 4);
    }
    if (!payloadValidated) {
      const storedCheck = await validate(api, draft.type, draft.payload);
      if (!storedCheck.ok) throw validationCliError(storedCheck);
      warnings = openChangesWarning
        ? [...storedCheck.warnings, openChangesWarning]
        : storedCheck.warnings;
    }

    let extraAttachments: Attachment[] = [];
    let wantedIds: string[] = [];
    if (draft.type === 'course_material') {
      const parsedMaterial = courseMaterialPayloadSchema.parse(draft.payload);
      wantedIds = parsedMaterial.files.map((item) => item.attachmentId);
      if (new Set(wantedIds).size !== wantedIds.length) {
        throw new CliError('validation_failed', 'files 中包含重复的 attachmentId。', 4);
      }
      let totalBytes = 0;
      for (const id of wantedIds) {
        const linked = draft.attachments.find((item) => item.id === id);
        if (!linked) {
          throw new CliError('attachments_not_ready', `附件 ${id} 未关联到当前投稿。`, 5);
        }
        if (linked.status === 'rejected') throw rejectedAttachmentError(linked);
        if (linked.status !== 'quarantined') {
          throw new CliError(
            'attachments_not_ready',
            `附件 ${linked.fileName} 尚未完成安全扫描（当前状态：${linked.status}）。`,
            5,
          );
        }
        totalBytes += linked.sizeBytes;
      }
      if (totalBytes > uploadPolicy.maxBytesPerSubmission) {
        await throwAttachmentLimit(api, draft.id, undefined, draft.attachments);
      }
      extraAttachments = draft.attachments.filter((item) => !wantedIds.includes(item.id));
      if (api.client === 'cli' && extraAttachments.length > 0) {
        const ok = options.confirmDelete
          ? await options.confirmDelete(
              extraAttachments.map((item) => item.fileName),
              false,
            )
          : false;
        if (!ok) {
          throw new CliError('confirmation_required', '未确认删除旧附件，未提交投稿。', 2, {
            submissionId: draft.id,
            lockVersion: draft.lockVersion,
            reviewUrl: reviewUrl(draft.id),
          });
        }
      }
    }

    const confirmationDetails = {
      submissionId: draft.id,
      lockVersion: draft.lockVersion,
      reviewUrl: reviewUrl(draft.id),
    };
    if (api.client === 'mcp') {
      if (options.confirmPrivacy !== true || options.confirmLicense !== true) {
        throw new CliError(
          'confirmation_required',
          '提交人工审核前，必须向用户展示稿件并获得隐私与授权确认（confirmPrivacy 与 confirmLicense 均设为 true）。草稿已保存。',
          2,
          confirmationDetails,
        );
      }
    } else {
      const previewDraft =
        draft.type === 'course_material'
          ? {
              ...draft,
              attachments: draft.attachments.filter((item) => wantedIds.includes(item.id)),
            }
          : draft;
      const confirmed = options.confirmSubmit
        ? await options.confirmSubmit(previewDraft, warnings)
        : false;
      if (!confirmed) {
        throw new CliError(
          'confirmation_required',
          `提交需要确认，草稿已保存（${draft.id}）：${reviewUrl(draft.id)}`,
          2,
          confirmationDetails,
        );
      }
    }

    for (const extra of extraAttachments) {
      await deleteAttachmentSafe(api, extra.id);
      removedAttachments.push(extra.fileName);
    }

    const submitted = await api.request(
      ROUTES.submissionSubmit(draft.id),
      submissionResponseSchema,
      {
        method: 'POST',
        body: {
          lockVersion: draft.lockVersion,
          confirmPrivacy: true,
          confirmLicense: true,
        },
      },
    );
    return {
      submissionId: submitted.id,
      status: submitted.status,
      title: submitted.title,
      lockVersion: submitted.lockVersion,
      reviewUrl: reviewUrl(submitted.id),
      warnings,
      removedAttachments,
    };
  } catch (error) {
    if (!unfinished || !(error instanceof CliError)) throw error;
    const { id: submissionId, lockVersion } = unfinished;
    const url = reviewUrl(submissionId);
    throw new CliError(
      error.code,
      `${error.message}草稿已保留（${submissionId}）：${url}`,
      error.exit,
      { ...(error.details as object | undefined), submissionId, lockVersion, reviewUrl: url },
      error.requestId,
    );
  } finally {
    await closeOpenedFiles(openedFiles);
  }
}
