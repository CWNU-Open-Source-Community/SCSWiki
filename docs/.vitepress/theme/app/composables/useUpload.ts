import {
  computed,
  getCurrentInstance,
  onBeforeUnmount,
  readonly,
  ref,
  type ComputedRef,
  type Ref,
} from 'vue';
import {
  attachmentResponseSchema,
  createAttachmentResponseSchema,
  deleteAttachmentResponseSchema,
  type Attachment,
  type AttachmentRejectCode,
} from '@scswiki/shared/contracts/attachments';
import { ROUTES } from '@scswiki/shared/routes';
import { uploadExtensionOf, type UploadPolicy } from '@scswiki/shared/upload-policy';
import { apiMock } from '../../api/base';
import { ApiError, useApi } from '../../api/client';

export type UploadPhase =
  | 'hashing'
  | 'requesting'
  | 'uploading'
  | 'verifying'
  | 'scanning'
  | 'ready'
  | 'failed'
  | 'cancelled';

export type UploadItem = {
  localId: string;
  attachmentId: string | null;
  name: string;
  size: number;
  phase: UploadPhase;
  progress: number;
  error: string | null;
};

const REJECT_CODE_MESSAGES: Record<AttachmentRejectCode, string> = {
  type_mismatch: '文件实际格式与扩展名不符，请检查文件是否被重命名。',
  hash_mismatch: '文件上传完整性校验未通过，请点击重试重新上传。',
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

export function explainAttachmentRejectCode(code: AttachmentRejectCode | string | null): string {
  if (code && Object.hasOwn(REJECT_CODE_MESSAGES, code)) {
    return REJECT_CODE_MESSAGES[code as AttachmentRejectCode];
  }
  return '文件未通过云端安全检查，请检查格式后重试。';
}

const POLL_SCHEDULE_MS = [2_000, 4_000, 8_000, 10_000] as const;
const MOCK_POLL_MS = 150;
const MOCK_STEP_MS = 70;

function formatMiB(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return Number.isInteger(mib) ? `${mib} MB` : `${mib.toFixed(1)} MB`;
}

function makeLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `local-${crypto.randomUUID()}`;
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function makeIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function computeSha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('当前浏览器环境不支持 Web Crypto SHA-256 文件校验，请使用现代浏览器。');
}

async function waitWhileHiddenOrDelay(delayMs: number, isAborted: () => boolean): Promise<boolean> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, delayMs);

    const checkAbort = setInterval(() => {
      if (isAborted()) {
        clearTimeout(timer);
        cleanup();
        resolve();
      }
    }, 80);

    function cleanup() {
      clearInterval(checkAbort);
    }
  });

  if (isAborted()) return false;

  if (typeof document !== 'undefined' && document.hidden) {
    await new Promise<void>((resolve) => {
      const onVisibility = () => {
        if (!document.hidden || isAborted()) {
          document.removeEventListener('visibilitychange', onVisibility);
          resolve();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
    });
  }

  return !isAborted();
}

export function useUpload(options: {
  ensureSubmissionId: () => Promise<string>;
  policy: UploadPolicy;
}): {
  items: Readonly<Ref<UploadItem[]>>;
  add(files: File[] | FileList): void;
  retry(localId: string): void;
  cancel(localId: string): void;
  remove(localId: string): Promise<void>;
  hydrateExisting(attachments: Attachment[]): void;
  busy: ComputedRef<boolean>;
} {
  const itemsRef = ref<UploadItem[]>([]);
  const filesByLocalId = new Map<string, File>();
  const activeXhrs = new Map<string, XMLHttpRequest>();
  const abortedLocalIds = new Set<string>();
  const mockFailedOnceIds = new Set<string>();
  const uploadQueue: string[] = [];
  let queueRunning = false;
  let unmounted = false;

  const busy = computed<boolean>(() =>
    itemsRef.value.some(
      (item) =>
        item.phase === 'hashing' ||
        item.phase === 'requesting' ||
        item.phase === 'uploading' ||
        item.phase === 'verifying' ||
        item.phase === 'scanning',
    ),
  );

  function updateItem(localId: string, patch: Partial<UploadItem>): UploadItem | null {
    const idx = itemsRef.value.findIndex((entry) => entry.localId === localId);
    if (idx === -1) return null;
    const updated: UploadItem = { ...itemsRef.value[idx]!, ...patch };
    const copy = [...itemsRef.value];
    copy[idx] = updated;
    itemsRef.value = copy;
    return updated;
  }

  function getItem(localId: string): UploadItem | undefined {
    return itemsRef.value.find((entry) => entry.localId === localId);
  }

  function isItemAborted(localId: string): boolean {
    return unmounted || abortedLocalIds.has(localId) || !getItem(localId);
  }

  function sendPresignedPut(
    localId: string,
    file: File,
    url: string,
    headers: Record<string, string>,
  ): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      activeXhrs.set(localId, xhr);
      xhr.open('PUT', url, true);
      xhr.withCredentials = false;

      for (const [headerName, headerValue] of Object.entries(headers)) {
        xhr.setRequestHeader(headerName, headerValue);
      }

      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0 && !isItemAborted(localId)) {
          const ratio = Math.max(0, Math.min(1, event.loaded / event.total));
          updateItem(localId, { progress: ratio });
        }
      };

      xhr.onload = () => {
        activeXhrs.delete(localId);
        if (xhr.status >= 200 && xhr.status < 300) {
          updateItem(localId, { progress: 1 });
          resolve({ ok: true });
        } else {
          resolve({
            ok: false,
            status: xhr.status,
            message: `云端存储返回异常状态（HTTP ${xhr.status}），请重试。`,
          });
        }
      };

      xhr.onerror = () => {
        activeXhrs.delete(localId);
        resolve({
          ok: false,
          status: 0,
          message: '上传至云端存储时网络连接中断，请点击重试。',
        });
      };

      xhr.onabort = () => {
        activeXhrs.delete(localId);
        resolve({
          ok: false,
          status: 0,
          message: '上传已取消。',
        });
      };

      xhr.send(file);
    });
  }

  async function simulateMockUpload(localId: string, file: File): Promise<boolean> {
    const steps = [0.25, 0.5, 0.75, 1];
    const shouldFailFirstAttempt = /fail/i.test(file.name) && !mockFailedOnceIds.has(localId);

    for (const step of steps) {
      const canContinue = await waitWhileHiddenOrDelay(MOCK_STEP_MS, () => isItemAborted(localId));
      if (!canContinue) return false;
      updateItem(localId, { progress: step });

      if (shouldFailFirstAttempt && step === 0.5) {
        mockFailedOnceIds.add(localId);
        updateItem(localId, {
          phase: 'failed',
          error: '模拟上传网络中断，请点击“重试”恢复上传。',
        });
        return false;
      }
    }
    return true;
  }

  async function pollUntilScanned(localId: string, attachmentId: string): Promise<void> {
    let attempt = 0;
    while (!isItemAborted(localId)) {
      const delayMs = apiMock
        ? MOCK_POLL_MS
        : (POLL_SCHEDULE_MS[Math.min(attempt, POLL_SCHEDULE_MS.length - 1)] ?? 10_000);
      attempt += 1;

      const canContinue = await waitWhileHiddenOrDelay(delayMs, () => isItemAborted(localId));
      if (!canContinue) return;

      try {
        const res = await useApi().request(ROUTES.attachment(attachmentId), {
          method: 'GET',
          schema: attachmentResponseSchema,
        });
        if (isItemAborted(localId)) return;

        const status = res.attachment.status;
        if (status === 'quarantined' || status === 'public') {
          updateItem(localId, { phase: 'ready', progress: 1, error: null });
          return;
        }
        if (status === 'rejected') {
          updateItem(localId, {
            phase: 'failed',
            error: explainAttachmentRejectCode(res.attachment.rejectCode),
          });
          return;
        }
        if (status === 'expired' || status === 'deleted') {
          updateItem(localId, {
            phase: 'failed',
            error: '上传文件已过期或已被清理，请点击重试重新上传。',
          });
          return;
        }
      } catch (err) {
        if (isItemAborted(localId)) return;
        const message =
          err instanceof ApiError ? err.message : '查询安全扫描状态失败，请点击重试。';
        updateItem(localId, { phase: 'failed', error: message });
        return;
      }
    }
  }

  async function processSingleItem(localId: string): Promise<void> {
    const file = filesByLocalId.get(localId);
    const current = getItem(localId);
    if (!file || !current || isItemAborted(localId)) return;

    const ext = uploadExtensionOf(file.name);
    if (!ext) {
      updateItem(localId, {
        phase: 'failed',
        error: '不支持该文件格式，请上传 PDF、ZIP、Office 文档、图片或 TXT/MD。',
      });
      return;
    }

    try {
      updateItem(localId, { phase: 'hashing', progress: 0, error: null });
      const sha256 = await computeSha256Hex(file);
      if (isItemAborted(localId)) return;

      updateItem(localId, { phase: 'requesting' });
      const submissionId = await options.ensureSubmissionId();
      if (isItemAborted(localId)) return;

      const declaredMime = file.type || options.policy.types[ext].mime;
      let presigned = await useApi().request(ROUTES.attachments, {
        method: 'POST',
        body: {
          submissionId,
          fileName: file.name,
          sizeBytes: file.size,
          mime: declaredMime,
          sha256,
        },
        idempotencyKey: makeIdempotencyKey(),
        schema: createAttachmentResponseSchema,
      });
      if (isItemAborted(localId)) return;

      updateItem(localId, {
        attachmentId: presigned.attachment.id,
        phase: 'uploading',
        progress: 0,
      });

      if (apiMock) {
        const mockOk = await simulateMockUpload(localId, file);
        if (!mockOk || isItemAborted(localId)) return;
      } else {
        let putResult = await sendPresignedPut(
          localId,
          file,
          presigned.upload.url,
          presigned.upload.headers,
        );
        if (isItemAborted(localId)) return;

        // F3.4: An expired URL (403 from storage) requests a new presigned URL once.
        if (!putResult.ok && putResult.status === 403) {
          presigned = await useApi().request(ROUTES.attachments, {
            method: 'POST',
            body: {
              submissionId,
              fileName: file.name,
              sizeBytes: file.size,
              mime: declaredMime,
              sha256,
            },
            idempotencyKey: makeIdempotencyKey(),
            schema: createAttachmentResponseSchema,
          });
          if (isItemAborted(localId)) return;
          updateItem(localId, {
            attachmentId: presigned.attachment.id,
            phase: 'uploading',
            progress: 0,
          });
          putResult = await sendPresignedPut(
            localId,
            file,
            presigned.upload.url,
            presigned.upload.headers,
          );
          if (isItemAborted(localId)) return;
        }

        if (!putResult.ok) {
          updateItem(localId, {
            phase: 'failed',
            error: putResult.message,
          });
          return;
        }
      }

      const attachmentId = getItem(localId)?.attachmentId ?? presigned.attachment.id;
      updateItem(localId, { phase: 'verifying', progress: 1 });

      const completed = await useApi().request(ROUTES.attachmentComplete(attachmentId), {
        method: 'POST',
        body: {},
        schema: attachmentResponseSchema,
      });
      if (isItemAborted(localId)) return;

      const afterCompleteStatus = completed.attachment.status;
      if (afterCompleteStatus === 'quarantined' || afterCompleteStatus === 'public') {
        updateItem(localId, { phase: 'ready', progress: 1, error: null });
        return;
      }
      if (afterCompleteStatus === 'rejected') {
        updateItem(localId, {
          phase: 'failed',
          error: explainAttachmentRejectCode(completed.attachment.rejectCode),
        });
        return;
      }

      updateItem(localId, { phase: 'scanning', progress: 1 });
      // Poll scanning status asynchronously so subsequent queued files can start hashing/uploading.
      void pollUntilScanned(localId, attachmentId);
    } catch (err) {
      if (isItemAborted(localId)) return;
      const message =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : '文件上传失败，请稍后重试。';
      updateItem(localId, {
        phase: 'failed',
        error: message,
      });
    }
  }

  async function drainQueue(): Promise<void> {
    if (queueRunning) return;
    queueRunning = true;
    try {
      while (uploadQueue.length > 0 && !unmounted) {
        const nextLocalId = uploadQueue.shift()!;
        if (!isItemAborted(nextLocalId)) {
          await processSingleItem(nextLocalId);
        }
      }
    } finally {
      queueRunning = false;
    }
  }

  function add(files: File[] | FileList): void {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;

    const activeItems = itemsRef.value.filter(
      (item) => item.phase !== 'cancelled' && item.phase !== 'failed',
    );
    let activeCount = activeItems.length;
    let activeBytes = activeItems.reduce((sum, item) => sum + item.size, 0);

    const added: UploadItem[] = [];

    for (const file of incoming) {
      const localId = makeLocalId();
      filesByLocalId.set(localId, file);

      const ext = uploadExtensionOf(file.name);
      if (!ext) {
        added.push({
          localId,
          attachmentId: null,
          name: file.name,
          size: file.size,
          phase: 'failed',
          progress: 0,
          error: '不支持该文件格式，请上传 PDF、ZIP、Office 文档、图片或 TXT/MD。',
        });
        continue;
      }

      if (file.size <= 0) {
        added.push({
          localId,
          attachmentId: null,
          name: file.name,
          size: file.size,
          phase: 'failed',
          progress: 0,
          error: '不能上传空文件（0 字节）。',
        });
        continue;
      }

      const typeRule = options.policy.types[ext];
      if (file.size > typeRule.maxBytes) {
        added.push({
          localId,
          attachmentId: null,
          name: file.name,
          size: file.size,
          phase: 'failed',
          progress: 0,
          error: `文件超过 ${ext.toUpperCase()} 单文件大小上限（最大 ${formatMiB(typeRule.maxBytes)}）。`,
        });
        continue;
      }

      if (activeCount >= options.policy.maxFilesPerSubmission) {
        added.push({
          localId,
          attachmentId: null,
          name: file.name,
          size: file.size,
          phase: 'failed',
          progress: 0,
          error: `单次投稿最多上传 ${options.policy.maxFilesPerSubmission} 个文件。`,
        });
        continue;
      }

      if (activeBytes + file.size > options.policy.maxBytesPerSubmission) {
        added.push({
          localId,
          attachmentId: null,
          name: file.name,
          size: file.size,
          phase: 'failed',
          progress: 0,
          error: `单次投稿附件总大小不能超过 ${formatMiB(options.policy.maxBytesPerSubmission)}。`,
        });
        continue;
      }

      activeCount += 1;
      activeBytes += file.size;

      added.push({
        localId,
        attachmentId: null,
        name: file.name,
        size: file.size,
        phase: 'hashing',
        progress: 0,
        error: null,
      });
      uploadQueue.push(localId);
    }

    itemsRef.value = [...itemsRef.value, ...added];
    void drainQueue();
  }

  function retry(localId: string): void {
    const existing = getItem(localId);
    const file = filesByLocalId.get(localId);
    if (!existing || !file) return;
    if (existing.phase !== 'failed' && existing.phase !== 'cancelled') return;

    abortedLocalIds.delete(localId);
    updateItem(localId, {
      attachmentId: null,
      phase: 'hashing',
      progress: 0,
      error: null,
    });
    uploadQueue.push(localId);
    void drainQueue();
  }

  function cancel(localId: string): void {
    const existing = getItem(localId);
    if (!existing || existing.phase === 'ready' || existing.phase === 'cancelled') return;

    abortedLocalIds.add(localId);
    const xhr = activeXhrs.get(localId);
    if (xhr) {
      activeXhrs.delete(localId);
      xhr.abort();
    }
    updateItem(localId, {
      phase: 'cancelled',
      error: null,
    });
  }

  async function remove(localId: string): Promise<void> {
    const existing = getItem(localId);
    if (!existing) return;

    abortedLocalIds.add(localId);
    const xhr = activeXhrs.get(localId);
    if (xhr) {
      activeXhrs.delete(localId);
      xhr.abort();
    }

    filesByLocalId.delete(localId);
    mockFailedOnceIds.delete(localId);
    itemsRef.value = itemsRef.value.filter((entry) => entry.localId !== localId);

    if (existing.attachmentId) {
      try {
        await useApi().request(ROUTES.attachment(existing.attachmentId), {
          method: 'DELETE',
          schema: deleteAttachmentResponseSchema,
        });
      } catch {
        // Ignore deletion failures if already deleted or expired on server.
      }
    }
  }

  function hydrateExisting(attachments: Attachment[]): void {
    const hydrated: UploadItem[] = attachments
      .filter((att) => att.status !== 'deleted')
      .map((att) => {
        const isReady = att.status === 'quarantined' || att.status === 'public';
        const isFailed = att.status === 'rejected' || att.status === 'expired';
        return {
          localId: `existing-${att.id}`,
          attachmentId: att.id,
          name: att.fileName,
          size: att.sizeBytes,
          phase: isReady ? 'ready' : isFailed ? 'failed' : 'scanning',
          progress: 1,
          error:
            att.status === 'rejected'
              ? explainAttachmentRejectCode(att.rejectCode)
              : att.status === 'expired'
                ? '历史上传文件已过期，请重新上传。'
                : null,
        };
      });
    itemsRef.value = hydrated;
    for (const item of hydrated) {
      if (item.phase === 'scanning' && item.attachmentId) {
        void pollUntilScanned(item.localId, item.attachmentId);
      }
    }
  }

  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      unmounted = true;
      for (const xhr of activeXhrs.values()) {
        xhr.abort();
      }
      activeXhrs.clear();
    });
  }

  return {
    items: readonly(itemsRef) as Readonly<Ref<UploadItem[]>>,
    add,
    retry,
    cancel,
    remove,
    hydrateExisting,
    busy,
  };
}
