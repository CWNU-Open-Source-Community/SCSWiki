import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import {
  allowedReasons,
  approveRequestSchema,
  avScanEngines,
  avScanStatuses,
  docFileOf,
  pagePathOf,
  payloadSchemaByType,
  pointRange,
  publicNameSchema,
  removalPublishedRequestSchema,
  reviewCommentRequestSchema,
  reviewNoteRequestSchema,
  semesterKey,
  supersedeSubmissionRequestSchema,
  takedownRequestSchema,
  warningCodes,
  type AdminSubmissionDetail,
  type ApproveInput,
  type AttachmentScanMeta,
  type AvScanEngine,
  type AvScanStatus,
  type SubmissionPayload,
} from '@scswiki/shared';
import type { FastifyRequest } from 'fastify';
import type { CommunityMaterialsFile } from '../../../../docs/.vitepress/community-materials';
import { audit, iso, job } from '../../content/actions';
import { splitPage } from '../../content/front-matter';
import {
  baseState,
  checkedMutation,
  contains,
  effectiveReader,
  effectiveSource,
  localReader,
  normalized,
  overlayReader,
  removalValid,
} from '../../content/page-source';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import type { Resolution } from '../../db/schema';
import { sqlState } from '../../db/tx';
import { fail } from '../../http/errors';
import { materialChunks, pageChunks, type Chunks } from '../../knowledge/patch-chunker';
import { changed, storeChunks, supersede } from '../../knowledge/patch-store';
import { assertVisible, pageLock, prepareRebuild } from '../../knowledge/rebuild';
import { retirePatches } from '../../knowledge/retire';
import { sha256 } from '../../lib/hmac';
import { loadAiPrereviewState } from '../../jobs/ai-prereview';
import { findPrivacyBoundaryReason } from '../../rag';
import { attachment, discard, duplicate, files, type FileRow } from '../attachments/repo';
import { storage } from '../attachments/service';
import { reverse } from '../ledger/service';
import { detail as submissionDetail, submission, type Sub } from '../submissions/repo';
import { parsePayload, ready } from '../submissions/service';
import {
  buildCreditTrailer,
  loadAuthorOpenChangesRequested,
  loadAuthorSummary,
  loadClaimInfo,
  loadMicroEditGroup,
  loadPreviousRevision,
  loadReviewHistory,
  loadStoredResolution,
} from './repo';

const execFileAsync = promisify(execFile);

type Warning = {
  code: (typeof warningCodes)[number];
  path: string;
  message: string;
};

const nonProseKeys = new Set([
  'type',
  'kind',
  'courseKey',
  'slug',
  'pagePath',
  'baseCommit',
  'baseSha256',
  'attachmentId',
  'issue',
  'scope',
  'basis',
  'sourceType',
  'artworkSymbol',
  'semester',
  'registrationOpen',
  'registrationClose',
  'start',
  'end',
  'target',
  'section',
  'url',
  'sourceUrl',
  'officialUrl',
  'referenceUrl',
  'sourceUrls',
]);

const phonePattern = /(?<!\d)1[3-9]\d{9}(?!\d)/;
const idCardPattern =
  /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/;
const studentNoPattern = /(?<!\d)20\d{10}(?!\d)/;
const qqGroupPattern =
  /(?:QQ\s*群|交流群|新生群|班级群|课程群|通知群|群号)[^\d\n]{0,8}[1-9]\d{5,9}(?!\d)/i;

function scanAttachmentMeta(row: FileRow): AttachmentScanMeta | null {
  if (!row.scan_result) return null;
  const raw = row.scan_result;
  const rawAv = typeof raw.av === 'string' ? raw.av : '';
  const av: AvScanStatus = (avScanStatuses as readonly string[]).includes(rawAv)
    ? (rawAv as AvScanStatus)
    : 'not_configured';
  const rawEngine = typeof raw.engine === 'string' ? raw.engine : '';
  const engine: AvScanEngine | undefined = (avScanEngines as readonly string[]).includes(rawEngine)
    ? (rawEngine as AvScanEngine)
    : undefined;
  const optCount = (val: unknown) =>
    typeof val === 'number' && Number.isInteger(val) && val >= 0 ? val : undefined;
  const optStr = (val: unknown) =>
    typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
  const reportUrlCandidate = optStr(raw.reportUrl);
  const reportUrl =
    reportUrlCandidate && /^https?:\/\/\S+$/i.test(reportUrlCandidate)
      ? reportUrlCandidate
      : undefined;
  const scannedAtCandidate = optStr(raw.scannedAt);
  const scannedAt =
    scannedAtCandidate && !Number.isNaN(Date.parse(scannedAtCandidate))
      ? new Date(scannedAtCandidate).toISOString()
      : undefined;

  return {
    detectedMime: typeof raw.detectedMime === 'string' ? raw.detectedMime : row.detected_mime,
    sha256Verified: Boolean(raw.sha256Verified ?? row.sha256_verified_at),
    av,
    entries: typeof raw.entries === 'number' ? raw.entries : null,
    inflatedBytes: typeof raw.inflatedBytes === 'number' ? raw.inflatedBytes : null,
    ...(engine !== undefined ? { engine } : {}),
    ...(optStr(raw.summary) !== undefined ? { summary: optStr(raw.summary) } : {}),
    ...(optCount(raw.malicious) !== undefined ? { malicious: optCount(raw.malicious) } : {}),
    ...(optCount(raw.suspicious) !== undefined ? { suspicious: optCount(raw.suspicious) } : {}),
    ...(optCount(raw.harmless) !== undefined ? { harmless: optCount(raw.harmless) } : {}),
    ...(optCount(raw.undetected) !== undefined ? { undetected: optCount(raw.undetected) } : {}),
    ...(optCount(raw.totalEngines) !== undefined
      ? { totalEngines: optCount(raw.totalEngines) }
      : {}),
    ...(optStr(raw.analysisId) !== undefined ? { analysisId: optStr(raw.analysisId) } : {}),
    ...(reportUrl !== undefined ? { reportUrl } : {}),
    ...(optStr(raw.error) !== undefined ? { error: optStr(raw.error) } : {}),
    ...(scannedAt !== undefined ? { scannedAt } : {}),
  };
}

export function collectWarnings(
  payload: Record<string, unknown>,
  attachments: { scan: ReturnType<typeof scanAttachmentMeta> }[],
): Warning[] {
  const warnings: Warning[] = [];
  const seen = new Set<string>();
  const push = (code: Warning['code'], path: string, message: string) => {
    const key = `${code}:${path}`;
    if (!seen.has(key)) {
      seen.add(key);
      warnings.push({ code, path, message });
    }
  };

  function walk(node: unknown, pathParts: string[]) {
    if (typeof node === 'string') {
      const lastKey = pathParts.at(-1) ?? '';
      if (nonProseKeys.has(lastKey) || /^https?:\/\/\S+$/i.test(node.trim())) return;
      const path = ['payload', ...pathParts].join('.');
      const withoutUrls = node.replace(/https?:\/\/\S+/gi, ' ');
      if (phonePattern.test(withoutUrls)) {
        push('phone_number', path, '疑似手机号，请核对');
      }
      if (idCardPattern.test(withoutUrls)) {
        push('id_number', path, '疑似身份证号，请核对');
      }
      if (studentNoPattern.test(withoutUrls)) {
        push('student_number', path, '疑似学号，请核对');
      }
      if (qqGroupPattern.test(withoutUrls)) {
        push('qq_group', path, '疑似 QQ 群号，请核对');
      }
      const privacyReason = findPrivacyBoundaryReason(withoutUrls);
      if (privacyReason) {
        push('privacy_boundary', path, `疑似涉及隐私边界（${privacyReason}），请核对`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child, idx) => {
        if (nonProseKeys.has(pathParts.at(-1) ?? '')) return;
        walk(child, [...pathParts, String(idx)]);
      });
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (nonProseKeys.has(key)) continue;
        walk(child, [...pathParts, key]);
      }
    }
  }

  walk(payload, []);
  attachments.forEach((item, index) => {
    const av = item.scan?.av;
    if (av === 'not_configured') {
      push('av_not_configured', `attachments.${index}`, '未进行病毒扫描');
    } else if (av === 'suspicious') {
      const engineName = item.scan?.engine === 'virustotal' ? 'VirusTotal' : '病毒引擎';
      const summary = item.scan?.summary ? `（${item.scan.summary}）` : '';
      push(
        'av_suspicious',
        `attachments.${index}`,
        `${engineName} 发现可疑特征${summary}，请重点人工复核附件内容`,
      );
    } else if (av === 'rate_limited' || av === 'scan_timeout' || av === 'scan_error') {
      push(
        'av_degraded',
        `attachments.${index}`,
        item.scan?.error ?? '病毒扫描超时或配额受限降级，请人工核验或点击重试扫描',
      );
    }
  });
  return warnings;
}

export async function getAdminSubmission(
  ctx: Context,
  id: string,
  callerId: string,
): Promise<AdminSubmissionDetail> {
  const subRow = await submission(ctx.db, id);
  const rawAttachments = await files(ctx.db, id);

  let diff: AdminSubmissionDetail['diff'] = { kind: 'none' };
  let computedBaseState: AdminSubmissionDetail['submission']['baseState'] | undefined;
  const parsedPayload = payloadSchemaByType[subRow.type].safeParse(subRow.payload);

  if (
    subRow.current_revision_no >= 1 &&
    parsedPayload.success &&
    (parsedPayload.data.type === 'page_revision' || parsedPayload.data.type === 'quick_fix')
  ) {
    const bs = await baseState(ctx, parsedPayload.data, ctx.db);
    computedBaseState = bs.state;
    if (parsedPayload.data.type === 'page_revision') {
      diff = {
        kind: 'markdown',
        before: bs.base,
        after: parsedPayload.data.proposedBody,
        current: bs.body,
        currentSha256: bs.currentSha256,
      };
    } else {
      diff = {
        kind: 'quote',
        before: parsedPayload.data.quote ?? '',
        after: parsedPayload.data.replacement ?? '',
        matchCount: bs.count,
      };
    }
  }

  const baseSub = await submissionDetail(ctx, ctx.db, subRow, computedBaseState);
  const adminAttachments = rawAttachments.map((row) => ({
    ...attachment(ctx, row),
    scan: scanAttachmentMeta(row),
  }));

  const [
    author,
    claim,
    previousRevision,
    history,
    resolution,
    group,
    aiPrereview,
    authorOpenChangesRequested,
  ] = await Promise.all([
    loadAuthorSummary(ctx.db, subRow.author_user_id),
    loadClaimInfo(ctx.db, subRow, callerId),
    loadPreviousRevision(ctx.db, id, subRow.current_revision_no),
    loadReviewHistory(ctx.db, id),
    loadStoredResolution(ctx.db, id),
    loadMicroEditGroup(
      ctx.db,
      subRow.author_user_id,
      parsedPayload.success ? pagePathOf(parsedPayload.data) : subRow.page_path,
    ),
    loadAiPrereviewState(ctx.db, id, subRow.current_revision_no, ctx.env.aiPrereviewEnabled),
    loadAuthorOpenChangesRequested(ctx.db, subRow.author_user_id, id),
  ]);

  const reasons = parsedPayload.success ? allowedReasons(parsedPayload.data) : [subRow.type];
  const points = reasons.map((reason) => ({
    reason,
    ...pointRange(reason, group),
  }));

  const publicNames: Record<string, string> = {};
  if (subRow.type === 'course_material') {
    const courseKey =
      typeof subRow.payload.courseKey === 'string' &&
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(subRow.payload.courseKey)
        ? subRow.payload.courseKey
        : 'course';
    rawAttachments.forEach((row, index) => {
      let suggested = `${courseKey}-material-${index + 1}`;
      if (row.public_key) {
        const fileName = row.public_key.split('/').pop() ?? '';
        const dot = fileName.lastIndexOf('.');
        const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
        const candidate = stem.length > 13 && stem[12] === '-' ? stem.slice(13) : '';
        if (publicNameSchema.safeParse(candidate).success) {
          suggested = candidate;
        }
      }
      publicNames[row.id] = suggested;
    });
  }

  const warnings = collectWarnings(subRow.payload, adminAttachments);

  return {
    submission: { ...baseSub, attachments: adminAttachments },
    author,
    warnings,
    resolution,
    claim,
    diff,
    previousRevision,
    points,
    publicNames,
    history,
    aiPrereview,
    authorOpenChangesRequested,
  };
}

export async function triggerAiPrereview(
  ctx: Context,
  id: string,
  reviewerId: string,
  requestId: string,
) {
  if (!ctx.env.aiPrereviewEnabled) {
    fail(
      'provider_not_configured',
      '当前未启用 AI 智能预审功能（请配置 SCS_AI_PREREVIEW_ENABLED=true）。',
    );
  }

  const aiPrereview = await ctx.db.tx(async (tx) => {
    const sub = await submission(tx, id, undefined, true);
    if (sub.current_revision_no < 1 || ['draft', 'withdrawn'].includes(sub.status)) {
      fail('invalid_state', '当前工单尚未提交，无法执行 AI 预审。');
    }

    const [existing] = await tx.query<{
      status: string;
      inFlightFresh: boolean;
      inCooldown: boolean;
    }>(
      `SELECT status,
              (status IN ('pending', 'running') AND updated_at > now() - interval '3 minutes') AS "inFlightFresh",
              (status IN ('completed', 'failed') AND updated_at > now() - interval '15 seconds') AS "inCooldown"
       FROM submission_ai_prereviews
       WHERE submission_id = $1 AND revision_no = $2
       FOR UPDATE`,
      [id, sub.current_revision_no],
    );

    if (existing?.inFlightFresh) {
      fail('request_in_progress', '该工单当前版本正在执行 AI 预审，请稍候刷新查看。');
    }
    if (existing?.inCooldown) {
      fail('rate_limited', '刚刚已执行过一次 AI 预审，请稍等 15 秒后再重新触发。');
    }

    await tx.query(
      `INSERT INTO submission_ai_prereviews(
         submission_id, revision_no, status, model, report, risk_level, generated_at, error_message, triggered_by_user_id, updated_at
       ) VALUES ($1, $2, 'pending', $3, NULL, NULL, NULL, NULL, $4, now())
       ON CONFLICT (submission_id, revision_no)
       DO UPDATE SET status = 'pending',
                     model = EXCLUDED.model,
                     report = NULL,
                     risk_level = NULL,
                     generated_at = NULL,
                     error_message = NULL,
                     triggered_by_user_id = EXCLUDED.triggered_by_user_id,
                     updated_at = now()`,
      [id, sub.current_revision_no, ctx.env.aiPrereviewModel, reviewerId],
    );

    await job(
      tx,
      'submission.ai_prereview',
      {
        submissionId: id,
        revisionNo: String(sub.current_revision_no),
      },
      ':manual:' + randomUUID(),
    );

    await audit(
      tx,
      reviewerId,
      'submission.ai_prereview.trigger',
      'submission',
      id,
      { revisionNo: sub.current_revision_no },
      requestId,
    );

    return loadAiPrereviewState(tx, id, sub.current_revision_no, ctx.env.aiPrereviewEnabled);
  });

  await ctx.redis.publish('scs:worker', '{"type":"wake"}');
  return { aiPrereview };
}

export async function claimSubmission(
  ctx: Context,
  id: string,
  reviewerId: string,
  requestId: string,
) {
  return ctx.db.tx(async (tx) => {
    const [sub] = await tx.query<Sub & { isSelf: boolean; activeOtherClaim: boolean }>(
      `SELECT s.*,
              (scs_effective_user(s.author_user_id) = scs_effective_user($2)) AS "isSelf",
              (s.status = 'in_review' AND s.claimed_by_user_id IS NOT NULL AND s.claimed_by_user_id <> $2 AND s.claim_expires_at > now()) AS "activeOtherClaim"
       FROM submissions s
       WHERE s.id = $1
       FOR UPDATE`,
      [id, reviewerId],
    );
    if (!sub) fail('not_found');
    if (!['submitted', 'in_review'].includes(sub.status)) fail('invalid_state');
    if (sub.isSelf) fail('self_review_forbidden');
    if (sub.activeOtherClaim) fail('already_claimed');

    const [updated] = await tx.query<{ claim_expires_at: Date }>(
      `UPDATE submissions
       SET status = 'in_review',
           claimed_by_user_id = $2,
           claim_expires_at = now() + interval '30 minutes',
           updated_at = now()
       WHERE id = $1
         AND status IN ('submitted', 'in_review')
         AND (claimed_by_user_id IS NULL OR claimed_by_user_id = $2 OR claim_expires_at <= now())
       RETURNING claim_expires_at`,
      [id, reviewerId],
    );
    if (!updated) fail('already_claimed');

    await tx.query(
      `INSERT INTO moderation_reviews(submission_id, revision_no, reviewer_user_id, action)
       VALUES ($1, $2, $3, 'claim')`,
      [id, sub.current_revision_no, reviewerId],
    );
    const [reviewer] = await tx.query<{ display_name: string }>(
      'SELECT display_name FROM users WHERE id = $1',
      [reviewerId],
    );
    await audit(tx, reviewerId, 'submission.claim', 'submission', id, undefined, requestId);
    return {
      claim: {
        reviewer: reviewer?.display_name ?? '',
        expiresAt: iso(updated.claim_expires_at),
        isMine: true,
      },
    };
  });
}

export async function releaseSubmission(
  ctx: Context,
  id: string,
  callerId: string,
  callerRole: 'user' | 'student' | 'reviewer' | 'admin',
  requestId: string,
) {
  return ctx.db.tx(async (tx) => {
    const [sub] = await tx.query<Sub & { claimLive: boolean }>(
      `SELECT s.*,
              (s.status = 'in_review' AND s.claimed_by_user_id IS NOT NULL AND s.claim_expires_at > now()) AS "claimLive"
       FROM submissions s
       WHERE s.id = $1
       FOR UPDATE`,
      [id],
    );
    if (!sub) fail('not_found');
    if (!sub.claimLive) fail('claim_lost');
    if (sub.claimed_by_user_id !== callerId && callerRole !== 'admin') fail('claim_lost');

    const updated = await tx.query(
      `UPDATE submissions
       SET claim_expires_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'in_review' AND claim_expires_at > now()
       RETURNING id`,
      [id],
    );
    if (!updated.length) fail('claim_lost');

    await tx.query(
      `INSERT INTO moderation_reviews(submission_id, revision_no, reviewer_user_id, action)
       VALUES ($1, $2, $3, 'release')`,
      [id, sub.current_revision_no, callerId],
    );
    await audit(tx, callerId, 'submission.release', 'submission', id, undefined, requestId);
    return { ok: true as const };
  });
}

export async function decideNegative(
  tx: Sql,
  id: string,
  reviewerId: string,
  action: 'reject' | 'request_changes',
  rawBody: unknown,
  requestId: string,
) {
  const input = reviewNoteRequestSchema.parse(rawBody);
  const [sub] = await tx.query<Sub & { isSelf: boolean; claimValid: boolean }>(
    `SELECT s.*,
            (scs_effective_user(s.author_user_id) = scs_effective_user($2)) AS "isSelf",
            (s.status = 'in_review' AND s.claimed_by_user_id = $2 AND s.claim_expires_at > now()) AS "claimValid"
     FROM submissions s
     WHERE s.id = $1
     FOR UPDATE`,
    [id, reviewerId],
  );
  if (!sub) fail('not_found');
  if (sub.isSelf) fail('self_review_forbidden');
  if (['draft', 'withdrawn', 'approved', 'rejected'].includes(sub.status)) {
    fail('invalid_state');
  }
  if (!sub.claimValid) fail('claim_lost');
  if (sub.current_revision_no !== input.revisionNo) fail('revision_conflict');

  const isReject = action === 'reject';
  const [updated] = await tx.query<{
    id: string;
    status: Sub['status'];
    awardedPoints: number | null;
    gitSyncStatus: Sub['git_sync_status'];
  }>(
    isReject
      ? `UPDATE submissions
         SET status = 'rejected',
             claimed_by_user_id = NULL,
             claim_expires_at = NULL,
             decided_by_user_id = $2,
             decided_at = now(),
             lock_version = lock_version + 1,
             updated_at = now()
         WHERE id = $1 AND status = 'in_review' AND claimed_by_user_id = $2 AND claim_expires_at > now() AND current_revision_no = $3
         RETURNING id, status, awarded_points AS "awardedPoints", git_sync_status AS "gitSyncStatus"`
      : `UPDATE submissions
         SET status = 'changes_requested',
             claimed_by_user_id = NULL,
             claim_expires_at = NULL,
             lock_version = lock_version + 1,
             updated_at = now()
         WHERE id = $1 AND status = 'in_review' AND claimed_by_user_id = $2 AND claim_expires_at > now() AND current_revision_no = $3
         RETURNING id, status, awarded_points AS "awardedPoints", git_sync_status AS "gitSyncStatus"`,
    [id, reviewerId, input.revisionNo],
  );
  if (!updated) fail('claim_lost');

  await tx.query(
    `INSERT INTO moderation_reviews(
       submission_id, revision_no, reviewer_user_id, action, note_to_author, internal_note
     ) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, input.revisionNo, reviewerId, action, input.noteToAuthor, input.internalNote ?? null],
  );

  const notificationKind = isReject ? 'submission.rejected' : 'submission.changes_requested';
  const dedupeKey = isReject
    ? `submission.rejected:${id}`
    : `submission.changes_requested:${id}:${input.revisionNo}`;
  await tx.query(
    `INSERT INTO notifications(user_id, kind, dedupe_key, payload)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (dedupe_key) DO NOTHING`,
    [
      sub.author_user_id,
      notificationKind,
      dedupeKey,
      JSON.stringify({
        submissionId: id,
        type: sub.type,
        revisionNo: input.revisionNo,
        title: sub.title,
        noteToAuthor: input.noteToAuthor,
      }),
    ],
  );

  await job(tx, 'bot.submission_status', {
    submissionId: id,
    revisionNo: String(input.revisionNo),
    action,
  });

  await audit(
    tx,
    reviewerId,
    isReject ? 'submission.reject' : 'submission.request_changes',
    'submission',
    id,
    { revisionNo: input.revisionNo },
    requestId,
  );
  return { submission: updated };
}

export async function supersedeSubmission(
  tx: Sql,
  id: string,
  reviewerId: string,
  rawBody: unknown,
  requestId: string,
) {
  const input = supersedeSubmissionRequestSchema.parse(rawBody ?? {});
  const [sub] = await tx.query<Sub & { isSelf: boolean }>(
    `SELECT s.*,
            (scs_effective_user(s.author_user_id) = scs_effective_user($2)) AS "isSelf"
     FROM submissions s
     WHERE s.id = $1
     FOR UPDATE`,
    [id, reviewerId],
  );
  if (!sub) fail('not_found');
  if (sub.isSelf) fail('self_review_forbidden');
  if (sub.status !== 'changes_requested') {
    fail('invalid_state', '仅退回待修改的工单可标记由新工单替代并关闭。');
  }

  let replacementTicketCode: string | null = null;
  if (input.supersededBySubmissionId) {
    if (input.supersededBySubmissionId === id) {
      fail('validation_failed', '替代工单不能是当前工单本身。');
    }
    const [replacement] = await tx.query<{ id: string }>(
      'SELECT id FROM submissions WHERE id = $1',
      [input.supersededBySubmissionId],
    );
    if (!replacement) {
      fail('not_found', '未找到指定的替代新工单。');
    }
    const suffix =
      replacement.id
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .slice(-6) || '000000';
    replacementTicketCode = `#SUB-${suffix}`;
  }

  const [updated] = await tx.query<{
    id: string;
    status: Sub['status'];
    awardedPoints: number | null;
    gitSyncStatus: Sub['git_sync_status'];
  }>(
    `UPDATE submissions
     SET status = 'withdrawn',
         claimed_by_user_id = NULL,
         claim_expires_at = NULL,
         decided_by_user_id = NULL,
         decided_at = NULL,
         awarded_points = NULL,
         git_sync_status = 'not_required',
         lock_version = lock_version + 1,
         updated_at = now()
     WHERE id = $1 AND status = 'changes_requested'
     RETURNING id, status, awarded_points AS "awardedPoints", git_sync_status AS "gitSyncStatus"`,
    [id],
  );
  if (!updated) fail('invalid_state');

  for (const a of await files(tx, id, true)) {
    await discard(tx, a, 'deleted', reviewerId);
  }

  const summaryPrefix = replacementTicketCode
    ? `已标记由新工单 ${replacementTicketCode}（${input.supersededBySubmissionId}）替代并关闭。`
    : '已标记由新提交工单替代并关闭。';
  const combinedInternalNote = (
    input.internalNote ? `${summaryPrefix} ${input.internalNote}` : summaryPrefix
  ).slice(0, 2000);

  const defaultAuthorNote = replacementTicketCode
    ? `该退回待修改工单已由你的新工单 ${replacementTicketCode} 替代并归档关闭（无需再次在原单重交，不扣减贡献值）。`
    : '该退回待修改工单已标记由新提交工单替代并归档关闭（无需再次在原单重交，不扣减贡献值）。';
  const customAuthorNote = input.noteToAuthor?.trim() || '';
  const authorVisibleNote = customAuthorNote
    ? `${defaultAuthorNote}\n${customAuthorNote}`.slice(0, 1000)
    : defaultAuthorNote;

  await tx.query(
    `INSERT INTO moderation_reviews(
       submission_id, revision_no, reviewer_user_id, action, note_to_author, internal_note
     ) VALUES ($1, $2, $3, 'comment', $4, $5)`,
    [id, sub.current_revision_no, reviewerId, authorVisibleNote, combinedInternalNote],
  );

  await tx.query(
    `INSERT INTO notifications(user_id, kind, dedupe_key, payload)
     VALUES ($1, 'submission.changes_requested', $2, $3::jsonb)
     ON CONFLICT (dedupe_key) DO UPDATE
       SET payload = EXCLUDED.payload,
           read_at = NULL,
           created_at = now()`,
    [
      sub.author_user_id,
      `submission.superseded:${id}`,
      JSON.stringify({
        submissionId: id,
        type: sub.type,
        revisionNo: sub.current_revision_no,
        title: sub.title,
        resolution: 'superseded',
        supersededBySubmissionId: input.supersededBySubmissionId ?? null,
        replacementTicketCode,
        noteToAuthor: authorVisibleNote,
      }),
    ],
  );

  await audit(
    tx,
    reviewerId,
    'submission.superseded',
    'submission',
    id,
    {
      previousStatus: 'changes_requested',
      status: 'withdrawn',
      revisionNo: sub.current_revision_no,
      supersededBySubmissionId: input.supersededBySubmissionId ?? null,
    },
    requestId,
  );
  return { submission: updated };
}

export async function addReviewComment(
  ctx: Context,
  id: string,
  reviewerId: string,
  rawBody: unknown,
  requestId: string,
) {
  const input = reviewCommentRequestSchema.parse(rawBody);
  return ctx.db.tx(async (tx) => {
    await submission(tx, id);
    const rev = await tx.query(
      'SELECT 1 FROM submission_revisions WHERE submission_id = $1 AND revision_no = $2',
      [id, input.revisionNo],
    );
    if (!rev.length) fail('revision_conflict');

    const [inserted] = await tx.query<{ created_at: Date }>(
      `INSERT INTO moderation_reviews(
         submission_id, revision_no, reviewer_user_id, action, internal_note
       ) VALUES ($1, $2, $3, 'comment', $4)
       RETURNING created_at`,
      [id, input.revisionNo, reviewerId, input.internalNote],
    );
    const [reviewer] = await tx.query<{ display_name: string }>(
      'SELECT display_name FROM users WHERE id = $1',
      [reviewerId],
    );
    await audit(
      tx,
      reviewerId,
      'submission.comment',
      'submission',
      id,
      { revisionNo: input.revisionNo },
      requestId,
    );
    return {
      review: {
        action: 'comment' as const,
        revisionNo: input.revisionNo,
        reviewer: reviewer?.display_name ?? '',
        noteToAuthor: null,
        internalNote: input.internalNote,
        createdAt: iso(inserted.created_at),
      },
    };
  });
}

function parseApproveInput(rawBody: unknown): ApproveInput {
  const parsed = approveRequestSchema.safeParse(rawBody);
  if (parsed.success) return parsed.data;
  if (rawBody && typeof rawBody === 'object') {
    const obj = rawBody as Record<string, unknown>;
    if (
      parsed.error.issues.every((issue) => issue.path[0] === 'points') &&
      typeof obj.points === 'number' &&
      Number.isInteger(obj.points)
    ) {
      fail('points_out_of_range');
    }
    if (
      parsed.error.issues.every((issue) => issue.path[0] === 'pointReason') &&
      typeof obj.pointReason === 'string'
    ) {
      fail('point_reason_not_allowed');
    }
    if (
      parsed.error.issues.every((issue) => issue.path[0] === 'publicNames') &&
      obj.publicNames &&
      typeof obj.publicNames === 'object' &&
      Object.values(obj.publicNames as Record<string, unknown>).some((val) => val === '')
    ) {
      fail('public_name_required');
    }
  }
  throw parsed.error;
}

type RenderedPagePlan = {
  snapshotKey: string;
  pageSource: string;
  chunks: Chunks;
  resolution: Resolution | null;
};

async function buildReaderFromDb(ctx: Context, db: Sql) {
  const rows = await db.query<{ page_path: string; page_source: string }>(
    `SELECT k.page_source, s.page_path
     FROM knowledge_patches k
     JOIN submissions s ON s.id = k.submission_id
     WHERE k.status = 'active' AND k.op = 'replace_page' AND k.page_source <> ''`,
  );
  const map = new Map(rows.map((row) => [docFileOf(row.page_path), row.page_source]));
  return {
    repo: overlayReader(localReader(ctx.env.contentRepoDir), map),
    overlaySignature: JSON.stringify(
      [...map.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, content]) => [path, sha256(content)]),
    ),
  };
}

async function renderPageApproval(
  ctx: Context,
  db: Sql,
  submissionId: string,
  payload: Exclude<SubmissionPayload, { type: 'course_material' }>,
  input: ApproveInput,
  approvedAt: Date,
): Promise<RenderedPagePlan> {
  const pagePath = pagePathOf(payload);
  const docPath = docFileOf(pagePath);
  const { repo, overlaySignature } = await buildReaderFromDb(ctx, db);
  const currentBefore = await effectiveSource(db, pagePath, ctx.env.contentRepoDir);
  const snapshotKey = JSON.stringify([
    currentBefore ? sha256(currentBefore) : null,
    overlaySignature,
  ]);

  let resolution: Resolution | null = null;
  let baseBody: string | null = null;

  if (payload.type === 'page_revision') {
    const bs = await baseState(ctx, payload, db);
    baseBody = bs.base;
    if (input.resolvedBody !== undefined) {
      if (input.againstSha256 !== bs.currentSha256) {
        fail('base_conflict', undefined, { currentSha256: bs.currentSha256 });
      }
      resolution = {
        resolvedBody: input.resolvedBody,
        againstSha256: input.againstSha256!,
        againstBody: bs.body,
      };
    } else if (bs.state === 'conflict') {
      fail('base_conflict', undefined, { currentSha256: bs.currentSha256 });
    }
  } else if (payload.type === 'quick_fix') {
    const bs = await baseState(ctx, payload, db);
    baseBody = bs.base;
    if (input.resolvedQuote !== undefined) {
      resolution = {
        resolvedQuote: input.resolvedQuote,
        resolvedReplacement: input.resolvedReplacement!,
      };
    } else if (!payload.quote || !payload.replacement || bs.count !== 1) {
      fail('quote_not_found');
    }
  }

  const mutatedFiles = await checkedMutation(
    {
      id: submissionId,
      payload,
      baseBody,
      resolution,
      approvedAt,
    },
    repo,
  );
  const mdFile = mutatedFiles.find((file) => file.path === docPath);
  if (!mdFile) fail('internal_error');
  const chunks = pageChunks(mdFile.content, pagePath);
  return {
    snapshotKey,
    pageSource: mdFile.content,
    chunks,
    resolution,
  };
}

export async function prepareApprove(
  ctx: Context,
  id: string,
  reviewerId: string,
  rawBody: unknown,
  requestId: string,
  onCommitted: () => void,
) {
  const input = parseApproveInput(rawBody);
  const sub = await submission(ctx.db, id);

  if (['approved', 'rejected'].includes(sub.status)) fail('already_decided');
  const [{ isSelf, claimValid }] = await ctx.db.query<{ isSelf: boolean; claimValid: boolean }>(
    `SELECT (scs_effective_user($1) = scs_effective_user($2)) AS "isSelf",
            ($3::text = 'in_review' AND $4::uuid = $2::uuid AND $5::timestamptz > now()) AS "claimValid"`,
    [sub.author_user_id, reviewerId, sub.status, sub.claimed_by_user_id, sub.claim_expires_at],
  );
  if (isSelf) fail('self_review_forbidden');
  if (!claimValid) fail('claim_lost');
  if (sub.current_revision_no !== input.revisionNo) fail('revision_conflict');

  const payload = parsePayload(sub);
  const pagePath = pagePathOf(payload);
  const gitSync = input.gitSync ?? true;

  if (!gitSync && payload.type !== 'quick_fix') {
    fail('validation_failed', '仅已修复的快速纠错可跳过 Git 同步。');
  }
  if (!gitSync && (input.resolvedBody !== undefined || input.resolvedQuote !== undefined)) {
    fail('validation_failed');
  }
  if (input.resolvedBody !== undefined && payload.type !== 'page_revision') {
    fail('validation_failed');
  }
  if (input.resolvedQuote !== undefined && payload.type !== 'quick_fix') {
    fail('validation_failed');
  }

  if (payload.type !== 'course_material') {
    await assertVisible(ctx.db, pagePath);
  }

  const allowed = allowedReasons(payload);
  if (!allowed.includes(input.pointReason)) fail('point_reason_not_allowed');
  const preGroup = await loadMicroEditGroup(ctx.db, sub.author_user_id, pagePath);
  const preRange = pointRange(input.pointReason, preGroup);
  if (input.points < preRange.min || input.points > preRange.max) {
    fail('points_out_of_range');
  }

  const preAttachments = await files(ctx.db, id);
  const publicKeyById = new Map<string, string>();
  let materialPatchChunks: Chunks = [];

  const approvedAt = new Date();

  if (payload.type === 'course_material') {
    ready(payload, preAttachments);
    if (!input.publicNames) fail('public_name_required');
    for (const item of payload.files) {
      if (!input.publicNames[item.attachmentId]) fail('public_name_required');
    }
    const seenHashes = new Set<string>();
    for (const att of preAttachments) {
      if (seenHashes.has(att.sha256)) fail('duplicate_file');
      seenHashes.add(att.sha256);
      await duplicate(ctx.db, payload.courseKey, att.sha256);
      const publicName = input.publicNames[att.id];
      if (!publicName) fail('public_name_required');
      publicKeyById.set(
        att.id,
        `public/materials/${payload.courseKey}/${att.sha256.slice(0, 12)}-${publicName}.${att.extension}`,
      );
    }
    // Pre-transaction HEAD check on every quarantine object (B4.6 / B4.9).
    for (const att of preAttachments) {
      const head = await storage(() => ctx.storage.head(att.quarantine_key!));
      if (
        !head ||
        head.size !== Number(att.size_bytes) ||
        (att.source_etag && head.etag !== att.source_etag)
      ) {
        fail('attachments_not_ready');
      }
    }
    const existingMaterial = await ctx.db.query(
      `SELECT 1
       FROM knowledge_patches p
       JOIN submissions s ON s.id = p.submission_id
       WHERE p.op = 'add'
         AND p.status <> 'revoked'
         AND s.payload->>'courseKey' = $1
         AND s.payload->>'category' = $2
         AND s.payload->>'title' = $3
       LIMIT 1`,
      [payload.courseKey, payload.category, payload.title],
    );
    if (existingMaterial.length > 0) fail('target_exists');

    const repo = await effectiveReader(ctx);
    const mutated = await checkedMutation(
      {
        id,
        payload,
        attachments: preAttachments.map((att) => ({
          id: att.id,
          publicKey: publicKeyById.get(att.id)!,
          sha256: att.sha256,
          sizeBytes: Number(att.size_bytes),
          ext: att.extension,
        })),
        approvedAt,
      },
      repo,
    );
    const parsedFile = JSON.parse(mutated[0].content) as CommunityMaterialsFile;
    const entry = parsedFile.entries.find((item) => item.submissionId === id);
    if (!entry) fail('internal_error');
    materialPatchChunks = materialChunks(entry, false);
  } else if (preAttachments.length > 0) {
    fail('attachments_not_ready');
  }

  let preRenderedPage: RenderedPagePlan | null = null;
  if (gitSync && payload.type !== 'course_material') {
    preRenderedPage = await renderPageApproval(ctx, ctx.db, id, payload, input, approvedAt);
  }

  return async (tx: Sql) => {
    // Step 2: Advisory page lock for page-based types (covers micro-edit group and page patches).
    if (payload.type !== 'course_material') {
      await pageLock(tx, pagePath);
      await assertVisible(tx, pagePath);
    }

    // Step 3: Lock author and reviewer rows FOR SHARE in id order.
    const userIds = [...new Set([sub.author_user_id, reviewerId])].sort();
    const lockedUsers = await tx.query<{
      id: string;
      role: 'student' | 'reviewer' | 'admin';
      status: string;
    }>('SELECT id, role, status FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE', [
      userIds,
    ]);
    const reviewerRow = lockedUsers.find((u) => u.id === reviewerId);
    if (!reviewerRow || reviewerRow.status !== 'active') fail('account_suspended');
    if (reviewerRow.role === 'student') fail('forbidden');

    // Step 4: Lock submission FOR UPDATE and re-verify invariants.
    const currentSub = await submission(tx, id, undefined, true);
    if (
      currentSub.author_user_id !== sub.author_user_id &&
      !userIds.includes(currentSub.author_user_id)
    ) {
      await tx.query('SELECT id FROM users WHERE id = $1 FOR SHARE', [currentSub.author_user_id]);
    }
    if (['approved', 'rejected'].includes(currentSub.status)) fail('already_decided');

    const [{ selfNow, claimNow }] = await tx.query<{ selfNow: boolean; claimNow: boolean }>(
      `SELECT (scs_effective_user($1) = scs_effective_user($2)) AS "selfNow",
              ($3::text = 'in_review' AND $4::uuid = $2::uuid AND $5::timestamptz > now()) AS "claimNow"`,
      [
        currentSub.author_user_id,
        reviewerId,
        currentSub.status,
        currentSub.claimed_by_user_id,
        currentSub.claim_expires_at,
      ],
    );
    if (selfNow) fail('self_review_forbidden');
    if (!claimNow) fail('claim_lost');
    if (currentSub.current_revision_no !== input.revisionNo) fail('revision_conflict');

    // Step 5: Load micro-edit group and validate reason + points.
    if (!allowed.includes(input.pointReason)) fail('point_reason_not_allowed');
    const group = await loadMicroEditGroup(tx, currentSub.author_user_id, pagePath);
    const range = pointRange(input.pointReason, group);
    if (input.points < range.min || input.points > range.max) fail('points_out_of_range');

    // Step 6: Lock attachments FOR UPDATE in id order.
    const lockedAttachments = await files(tx, id, true);
    if (payload.type === 'course_material') {
      ready(payload, lockedAttachments);
      for (const att of lockedAttachments) {
        if (!publicKeyById.has(att.id)) fail('attachments_not_ready');
        await duplicate(tx, payload.courseKey, att.sha256);
      }
      const dupTitle = await tx.query(
        `SELECT 1
         FROM knowledge_patches p
         JOIN submissions s ON s.id = p.submission_id
         WHERE p.op = 'add'
           AND p.status <> 'revoked'
           AND s.payload->>'courseKey' = $1
           AND s.payload->>'category' = $2
           AND s.payload->>'title' = $3
         LIMIT 1`,
        [payload.courseKey, payload.category, payload.title],
      );
      if (dupTitle.length > 0) fail('target_exists');
    } else if (lockedAttachments.length > 0) {
      fail('attachments_not_ready');
    }

    // Step 7: Re-verify effective page source; re-render only if drifted.
    let activePagePlan = preRenderedPage;
    if (gitSync && payload.type !== 'course_material') {
      const { overlaySignature } = await buildReaderFromDb(ctx, tx);
      const currentEff = await effectiveSource(tx, pagePath, ctx.env.contentRepoDir);
      const currentKey = JSON.stringify([currentEff ? sha256(currentEff) : null, overlaySignature]);
      if (!activePagePlan || activePagePlan.snapshotKey !== currentKey) {
        activePagePlan = await renderPageApproval(ctx, tx, id, payload, input, approvedAt);
      }
    }

    const resolution = activePagePlan?.resolution ?? null;
    const gitSyncStatus = gitSync ? 'pending' : 'not_required';

    // Step 8: Insert moderation_reviews ('approve').
    await tx.query(
      `INSERT INTO moderation_reviews(
         submission_id, revision_no, reviewer_user_id, action,
         points, point_reason, note_to_author, internal_note, resolution
       ) VALUES ($1, $2, $3, 'approve', $4, $5, $6, $7, $8::jsonb)`,
      [
        id,
        input.revisionNo,
        reviewerId,
        input.points,
        input.pointReason,
        input.noteToAuthor ?? null,
        input.internalNote ?? null,
        resolution ? JSON.stringify(resolution) : null,
      ],
    );

    // Step 9: Update submission.
    const [updatedSub] = await tx.query<{
      id: string;
      status: 'approved';
      awardedPoints: number;
      gitSyncStatus: 'pending' | 'not_required';
    }>(
      `UPDATE submissions
       SET status = 'approved',
           claimed_by_user_id = NULL,
           claim_expires_at = NULL,
           decided_by_user_id = $2,
           decided_at = $3,
           awarded_points = $4,
           git_sync_status = $5,
           lock_version = lock_version + 1,
           updated_at = now()
       WHERE id = $1 AND status = 'in_review'
       RETURNING id, status, awarded_points AS "awardedPoints", git_sync_status AS "gitSyncStatus"`,
      [id, reviewerId, approvedAt, input.points, gitSyncStatus],
    );
    if (!updatedSub) fail('claim_lost');

    // Step 10: Insert award ledger row.
    const semester = semesterKey(approvedAt);
    const mergedIntoLedgerId = range.mergedIntoLedgerId;
    const [ledgerRow] = await tx.query<{ id: string }>(
      `INSERT INTO contribution_ledger(
         user_id, kind, delta_points, reason_code, semester_key,
         submission_id, merged_into_ledger_id, reviewer_id
       ) VALUES ($1, 'award', $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        currentSub.author_user_id,
        input.points,
        input.pointReason,
        semester,
        id,
        mergedIntoLedgerId,
        reviewerId,
      ],
    );

    // Step 11: Promote attachments and enqueue attachment.promote jobs.
    if (payload.type === 'course_material') {
      for (const att of lockedAttachments) {
        const publicKey = publicKeyById.get(att.id)!;
        try {
          const promoted = await tx.query(
            `UPDATE attachments
             SET status = 'promoting', public_key = $2, course_key = $3, updated_at = now()
             WHERE id = $1 AND status = 'quarantined'
             RETURNING id`,
            [att.id, publicKey, payload.courseKey],
          );
          if (!promoted.length) fail('attachments_not_ready');
        } catch (error) {
          if (sqlState(error) === '23505') fail('duplicate_file');
          throw error;
        }
        await job(tx, 'attachment.promote', { attachmentId: att.id });
      }
    }

    // Step 12: Supersede older page patches and insert knowledge_patches + chunks.
    const targetUrl = normalized(pagePath);
    let knowledge: { patchId: string | null; live: boolean } = { patchId: null, live: false };
    if (gitSync) {
      const isMaterial = payload.type === 'course_material';
      if (!isMaterial) {
        await supersede(tx, targetUrl);
      }
      const [patch] = await tx.query<{ id: string; version: number }>(
        `INSERT INTO knowledge_patches(submission_id, op, target_url, page_source)
         VALUES ($1, $2, $3, $4)
         RETURNING id, version`,
        [
          id,
          isMaterial ? 'add' : 'replace_page',
          targetUrl,
          isMaterial ? null : activePagePlan!.pageSource,
        ],
      );
      await storeChunks(
        tx,
        patch.id,
        patch.version,
        isMaterial ? materialPatchChunks : activePagePlan!.chunks,
      );
      knowledge = { patchId: patch.id, live: true };

      // Step 13: Insert git_sync_jobs with snapshotted credit_trailer and resolution.
      const creditTrailer = await buildCreditTrailer(
        tx,
        currentSub.credit_mode,
        currentSub.author_user_id,
      );
      await tx.query(
        `INSERT INTO git_sync_jobs(submission_id, status, credit_trailer, resolution)
         VALUES ($1, 'pending', $2, $3::jsonb)`,
        [id, creditTrailer, resolution ? JSON.stringify(resolution) : null],
      );
    }

    // Step 14: Insert page_contributors, notification, and bot.fanout job.
    await tx.query(
      `INSERT INTO page_contributors(
         page_path, source, user_id, submission_id, credit_mode, contribution_count, last_contributed_at
       ) VALUES ($1, 'submission', $2, $3, $4, 1, $5)`,
      [pagePath, currentSub.author_user_id, id, currentSub.credit_mode, approvedAt],
    );
    const [notification] = await tx.query<{ id: string }>(
      `INSERT INTO notifications(user_id, kind, dedupe_key, payload)
       VALUES ($1, 'submission.approved', $2, $3::jsonb)
       RETURNING id`,
      [
        currentSub.author_user_id,
        `submission.approved:${id}`,
        JSON.stringify({
          submissionId: id,
          title: currentSub.title,
          points: input.points,
          pointReason: input.pointReason,
          semester,
          pagePath,
          noteToAuthor: input.noteToAuthor ?? null,
        }),
      ],
    );
    await job(tx, 'bot.fanout', { notificationId: notification.id });
    await job(tx, 'bot.submission_status', {
      submissionId: id,
      revisionNo: String(input.revisionNo),
      action: 'approve',
    });

    // Step 15: Insert audit_logs and complete idempotency response.
    await audit(
      tx,
      reviewerId,
      'submission.approve',
      'submission',
      id,
      {
        revisionNo: input.revisionNo,
        points: input.points,
        pointReason: input.pointReason,
        gitSync,
        patchId: knowledge.patchId,
      },
      requestId,
    );

    onCommitted();
    return {
      submission: updatedSub,
      ledgerEntryId: ledgerRow.id,
      mergedIntoLedgerId,
      semester,
      knowledge,
    };
  };
}

export async function prepareTakedown(
  ctx: Context,
  req: FastifyRequest,
  id: string,
  adminId: string,
  onCommitted: () => void,
) {
  const input = takedownRequestSchema.parse(req.body);
  const sub = await submission(ctx.db, id);
  if (sub.status !== 'approved') fail('invalid_state');

  const pagePath = sub.page_path;
  const isMaterial = sub.type === 'course_material';
  const [preJob] = await ctx.db.query<{ status: string }>(
    'SELECT status FROM git_sync_jobs WHERE submission_id = $1',
    [id],
  );
  const preMerged = preJob?.status === 'synced' || sub.git_sync_status === 'synced';
  const rebuild =
    !isMaterial && !preMerged && pagePath
      ? await prepareRebuild(ctx, pagePath, { excludeSubmissionId: id })
      : null;

  return async (tx: Sql) => {
    if (!isMaterial && pagePath) {
      await pageLock(tx, pagePath);
    }

    const [{ effectiveAuthor }] = await tx.query<{ effectiveAuthor: string }>(
      'SELECT scs_effective_user($1) AS "effectiveAuthor"',
      [sub.author_user_id],
    );
    const userIds = [...new Set([effectiveAuthor, adminId])].sort();
    await tx.query('SELECT id FROM users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [
      userIds,
    ]);

    const currentSub = await submission(tx, id, undefined, true);
    if (currentSub.status !== 'approved') fail('invalid_state');

    const lockedAttachments = await files(tx, id, true);

    let reversalId: string | null = null;
    if (input.reverseAward) {
      const [award] = await tx.query<{ id: string }>(
        "SELECT id FROM contribution_ledger WHERE submission_id = $1 AND kind = 'award'",
        [id],
      );
      if (!award) fail('invalid_state');
      const reversed = await reverse(tx, req, adminId, award.id, input.reason);
      reversalId = reversed.entry.id;
    }

    for (const att of lockedAttachments) {
      if (att.status !== 'deleted') {
        await tx.query(
          `UPDATE attachments
           SET status = 'deleted', deleted_at = now(), updated_at = now()
           WHERE id = $1 AND status <> 'deleted'`,
          [att.id],
        );
        await job(tx, 'attachment.delete_object', { attachmentId: att.id }, ':takedown');
        await audit(tx, adminId, 'attachment.deleted', 'attachment', att.id, {
          status: 'deleted',
        });
      }
    }

    const [jobRow] = await tx.query<{
      id: string;
      status: string;
      batch_id: string | null;
    }>('SELECT id, status, batch_id FROM git_sync_jobs WHERE submission_id = $1 FOR UPDATE', [id]);
    const isMerged = jobRow?.status === 'synced' || currentSub.git_sync_status === 'synced';
    const needsManualRemoval = isMerged;

    if (isMaterial || !isMerged) {
      const [revoked] = await tx.query<{ id: string }>(
        `UPDATE knowledge_patches
         SET status = 'revoked',
             retired_at = coalesce(retired_at, now()),
             version = version + 1,
             updated_at = now()
         WHERE submission_id = $1 AND status <> 'revoked'
         RETURNING id`,
        [id],
      );
      if (revoked) {
        await tx.query('DELETE FROM knowledge_patch_chunks WHERE patch_id = $1', [revoked.id]);
        await audit(tx, adminId, 'knowledge.revoked', 'knowledge_patch', revoked.id);
      }

      if (!isMaterial && pagePath) {
        const runRebuild =
          rebuild ?? (await prepareRebuild(ctx, pagePath, { excludeSubmissionId: id }));
        await runRebuild(tx);
      }

      if (jobRow && jobRow.status !== 'synced') {
        await tx.query(
          `UPDATE git_sync_jobs
           SET status = 'failed_terminal',
               last_error_code = 'taken_down',
               last_error_message = $2,
               locked_by = NULL,
               locked_until = NULL,
               updated_at = now()
           WHERE id = $1 AND status <> 'synced'`,
          [jobRow.id, input.reason.slice(0, 500)],
        );
        await tx.query(
          "UPDATE submissions SET git_sync_status = 'failed_terminal', updated_at = now() WHERE id = $1 AND git_sync_status <> 'synced'",
          [id],
        );
      }
    } else if (pagePath) {
      const targetUrl = normalized(pagePath);
      const superseded = await tx.query<{ id: string }>(
        `UPDATE knowledge_patches
         SET status = 'superseded',
             retired_at = coalesce(retired_at, now()),
             version = version + 1,
             updated_at = now()
         WHERE target_url = $1 AND op = 'replace_page' AND submission_id <> $2 AND status = 'active'
         RETURNING id`,
        [targetUrl, id],
      );
      for (const row of superseded) {
        await audit(tx, adminId, 'knowledge.superseded', 'knowledge_patch', row.id);
      }

      const [existingPatch] = await tx.query<{ id: string }>(
        'SELECT id FROM knowledge_patches WHERE submission_id = $1 FOR UPDATE',
        [id],
      );
      let hidingPatchId: string;
      if (existingPatch) {
        await tx.query(
          `UPDATE knowledge_patches
           SET status = 'active',
               retired_at = NULL,
               page_source = '',
               synced_commit = NULL,
               removal_commit = CASE WHEN page_source = '' THEN removal_commit ELSE NULL END,
               version = version + 1,
               updated_at = now()
           WHERE id = $1`,
          [existingPatch.id],
        );
        hidingPatchId = existingPatch.id;
      } else {
        const [inserted] = await tx.query<{ id: string }>(
          `INSERT INTO knowledge_patches(submission_id, op, target_url, page_source, status)
           VALUES ($1, 'replace_page', $2, '', 'active')
           RETURNING id`,
          [id, targetUrl],
        );
        hidingPatchId = inserted.id;
      }
      await tx.query('DELETE FROM knowledge_patch_chunks WHERE patch_id = $1', [hidingPatchId]);
      await audit(tx, adminId, 'knowledge.hidden', 'knowledge_patch', hidingPatchId);
    }

    await audit(
      tx,
      adminId,
      'submission.takedown',
      'submission',
      id,
      {
        reason: input.reason,
        reverseAward: input.reverseAward,
        reversalId,
        needsManualRemoval,
      },
      req.id,
    );

    onCommitted();
    return {
      ok: true as const,
      reversalId,
      needsManualRemoval,
    };
  };
}

function parseRemovalCommit(rawBody: unknown): string {
  const parsed = removalPublishedRequestSchema.safeParse(rawBody);
  if (parsed.success) return parsed.data.commit;
  if (
    rawBody &&
    typeof rawBody === 'object' &&
    parsed.error.issues.every((issue) => issue.path[0] === 'commit') &&
    typeof (rawBody as Record<string, unknown>).commit === 'string'
  ) {
    fail('removal_commit_invalid');
  }
  throw parsed.error;
}

async function newestOnMain(root: string, commits: string[]): Promise<string> {
  const unique = [...new Set(commits)];
  if (unique.length === 1) return unique[0];
  for (const candidate of unique) {
    let coversAll = true;
    for (const other of unique) {
      if (other !== candidate && !(await contains(root, other, candidate))) {
        coversAll = false;
        break;
      }
    }
    if (coversAll) return candidate;
  }
  const { stdout } = await execFileAsync('git', ['rev-list', '--topo-order', 'main'], {
    cwd: root,
    timeout: 4000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const order = stdout.trim().split('\n');
  let best = unique[0];
  let bestIndex = order.indexOf(best);
  for (const candidate of unique.slice(1)) {
    const idx = order.indexOf(candidate);
    if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) {
      best = candidate;
      bestIndex = idx;
    }
  }
  return best;
}

export async function recordRemovalPublished(
  ctx: Context,
  id: string,
  adminId: string,
  rawBody: unknown,
  requestId: string,
) {
  const commit = parseRemovalCommit(rawBody);
  const root = ctx.env.contentRepoDir;
  if (!root) fail('not_configured');

  const [info] = await ctx.db.query<{
    id: string;
    pagePath: string | null;
    patchId: string | null;
    patchStatus: string | null;
    op: string | null;
    targetUrl: string | null;
    pageSource: string | null;
    removalCommit: string | null;
    mergeCommitSha: string | null;
  }>(
    `SELECT s.id,
            s.page_path AS "pagePath",
            p.id AS "patchId",
            p.status AS "patchStatus",
            p.op,
            p.target_url AS "targetUrl",
            p.page_source AS "pageSource",
            p.removal_commit AS "removalCommit",
            j.merge_commit_sha AS "mergeCommitSha"
     FROM submissions s
     LEFT JOIN knowledge_patches p ON p.submission_id = s.id
     LEFT JOIN git_sync_jobs j ON j.submission_id = s.id
     WHERE s.id = $1`,
    [id],
  );
  if (!info) fail('not_found');
  if (
    !info.patchId ||
    info.op !== 'replace_page' ||
    info.pageSource !== '' ||
    !info.pagePath ||
    !info.targetUrl ||
    !info.mergeCommitSha
  ) {
    fail('invalid_state');
  }

  const valid = await removalValid(root, info.mergeCommitSha, commit, info.pagePath);
  if (!valid) fail('removal_commit_invalid');

  if (info.patchStatus === 'retired') {
    const stillHidden = await ctx.db.query(
      "SELECT 1 FROM knowledge_patches WHERE target_url = $1 AND op = 'replace_page' AND status = 'active' AND page_source = ''",
      [info.targetUrl],
    );
    return { ok: true as const, visible: stillHidden.length === 0 };
  }

  const targetUrl = info.targetUrl;
  const pagePath = info.pagePath;

  const existingHiding = await ctx.db.query<{
    id: string;
    removal_commit: string | null;
  }>(
    `SELECT id, removal_commit
     FROM knowledge_patches
     WHERE target_url = $1
       AND op = 'replace_page'
       AND page_source = ''
       AND status IN ('active', 'superseded')`,
    [targetUrl],
  );
  const candidateCommits = existingHiding.map((row) =>
    row.id === info.patchId ? commit : row.removal_commit,
  );
  const preNewest = candidateCommits.every((c): c is string => Boolean(c))
    ? await newestOnMain(root, candidateCommits)
    : null;

  const syncedCommitSet = await ctx.db.tx(async (tx) => {
    await pageLock(tx, pagePath);
    const [patchRow] = await tx.query<{
      id: string;
      status: string;
      page_source: string | null;
    }>('SELECT id, status, page_source FROM knowledge_patches WHERE id = $1 FOR UPDATE', [
      info.patchId,
    ]);
    if (!patchRow || patchRow.page_source !== '') fail('invalid_state');
    if (patchRow.status === 'retired') return null;
    if (!['active', 'superseded'].includes(patchRow.status)) fail('invalid_state');

    await tx.query(
      `UPDATE knowledge_patches
       SET removal_commit = $2, version = version + 1, updated_at = now()
       WHERE id = $1`,
      [patchRow.id, commit],
    );

    const hidingRows = await tx.query<{
      id: string;
      status: string;
      removal_commit: string | null;
    }>(
      `SELECT id, status, removal_commit
       FROM knowledge_patches
       WHERE target_url = $1
         AND op = 'replace_page'
         AND page_source = ''
         AND status IN ('active', 'superseded')
       FOR UPDATE`,
      [targetUrl],
    );
    const activeHiding = hidingRows.find((row) => row.status === 'active');
    if (!activeHiding) return null;

    let newest: string | null = null;
    if (hidingRows.every((row) => row.removal_commit !== null)) {
      const inTxCommits = hidingRows.map((row) => row.removal_commit!);
      const sameSet =
        preNewest !== null &&
        inTxCommits.length === candidateCommits.length &&
        inTxCommits.every((c) => candidateCommits.includes(c));
      newest = sameSet ? preNewest : await newestOnMain(root, inTxCommits);
      await tx.query(
        `UPDATE knowledge_patches
         SET synced_commit = $2, version = version + 1, updated_at = now()
         WHERE id = $1 AND status = 'active'`,
        [activeHiding.id, newest],
      );
    }

    await audit(
      tx,
      adminId,
      'submission.removal_published',
      'submission',
      id,
      { commit, syncedCommit: newest },
      requestId,
    );
    return newest;
  });

  const indexCommit = ctx.assistant.indexInfo()?.gitCommit ?? null;
  if (
    syncedCommitSet &&
    indexCommit &&
    (indexCommit === syncedCommitSet || (await contains(root, syncedCommitSet, indexCommit)))
  ) {
    await retirePatches(ctx, indexCommit);
  } else {
    await changed(ctx);
  }

  const remainingHidden = await ctx.db.query(
    "SELECT 1 FROM knowledge_patches WHERE target_url = $1 AND op = 'replace_page' AND status = 'active' AND page_source = ''",
    [targetUrl],
  );
  const visible =
    remainingHidden.length === 0 &&
    Boolean(
      syncedCommitSet &&
      indexCommit &&
      (indexCommit === syncedCommitSet || (await contains(root, syncedCommitSet, indexCommit))),
    );
  return { ok: true as const, visible };
}
