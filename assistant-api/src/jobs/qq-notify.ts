import { toQqSafeText, type SubmissionType } from '@scswiki/shared';
import { cardText } from '../bot/proactive-card';
import { buildKeyboardPair, mdLink } from '../bot/qq-markdown';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { isReviewOnlyHandle } from '../http/guards';
import { limit } from '../http/rate-limit';
import {
  isValidQqNumericId,
  onebotAt,
  onebotText,
  sanitizeOneBotInlineText,
  sendOneBotGroupMsg,
  sendOneBotPrivateMsg,
  type OneBotClientConfig,
  type OneBotSegment,
} from '../integrations/onebot';
import { sendQqProactiveGroup, type QqSmartPayload } from '../integrations/qq-official';
import { open } from '../lib/crypto-box';

export type SubmissionModerationNotifyAction = 'approve' | 'request_changes' | 'reject';

const SUBMISSION_TYPE_LABELS: Record<SubmissionType, string> = {
  course_material: '补充课程资料',
  page_revision: '修订现有词条',
  quick_fix: '快速纠错',
  event_entry: '竞赛与活动',
  faq_guide: '补充问答/指南',
};

export function formatSubmissionTicketCode(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const suffix = clean.slice(-6) || '000000';
  return `#SUB-${suffix}`;
}

function normalizeSiteOrigin(raw?: string): string {
  const candidate = raw?.trim() || 'https://scswiki.com';
  return new URL('/', candidate).origin;
}

export function buildSubmissionPageUrl(
  siteOrigin: string | undefined,
  pagePath: string | null,
): string {
  const origin = normalizeSiteOrigin(siteOrigin);
  if (!pagePath || !pagePath.startsWith('/')) return `${origin}/`;
  return new URL(pagePath, origin).href;
}

export function buildContributionsUrl(siteOrigin: string | undefined): string {
  return new URL('/account/contributions', normalizeSiteOrigin(siteOrigin)).href;
}

export function buildReviewItemUrl(siteOrigin: string | undefined, submissionId: string): string {
  return `${normalizeSiteOrigin(siteOrigin)}/review/item?id=${encodeURIComponent(submissionId)}`;
}

export function buildApprovedOneBotSegments(input: {
  title: string;
  type: SubmissionType;
  points: number;
  pageUrl: string;
  mentionQq?: string | null;
}): OneBotSegment[] {
  const safeTitle = sanitizeOneBotInlineText(input.title, 80);
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const points = Math.max(0, Math.trunc(input.points));

  if (input.mentionQq && isValidQqNumericId(input.mentionQq)) {
    return [
      onebotAt(input.mentionQq),
      onebotText(
        [
          ' 🎉 恭喜！你的投稿已通过审核上线',
          `• 标题：《${safeTitle}》`,
          `• 类型：${typeLabel}`,
          `• 奖励：+${points} 贡献值`,
          `• 页面：${input.pageUrl}`,
        ].join('\n'),
      ),
    ];
  }

  return [
    onebotText(
      [
        '🎉 SCSWiki 新贡献已上线！',
        `• 标题：《${safeTitle}》`,
        `• 类型：${typeLabel}`,
        `• 奖励：+${points} 贡献值`,
        `• 页面：${input.pageUrl}`,
      ].join('\n'),
    ),
  ];
}

export function buildChangesRequestedOneBotSegments(input: {
  title: string;
  contributionsUrl: string;
  mentionQq: string;
}): OneBotSegment[] {
  const safeTitle = sanitizeOneBotInlineText(input.title, 80);
  return [
    onebotAt(input.mentionQq),
    onebotText(
      ` 你提交的《${safeTitle}》收到了审核修改意见，请前往 ${input.contributionsUrl} 查看并修改重交。`,
    ),
  ];
}

export function buildRejectedPrivateOneBotSegments(input: {
  title: string;
  contributionsUrl: string;
}): OneBotSegment[] {
  const safeTitle = sanitizeOneBotInlineText(input.title, 80);
  return [
    onebotText(
      [
        '📬 投稿审核状态通知',
        `你提交的《${safeTitle}》未通过本次审核，请前往 ${input.contributionsUrl} 查看站内详情。`,
      ].join('\n'),
    ),
  ];
}

export function buildMaintainerReviewAlertOneBotSegments(input: {
  submissionId: string;
  revisionNo: number;
  title: string;
  type: SubmissionType;
  authorDisplayName: string;
  isAnonymous: boolean;
  attachmentCount: number;
  reviewUrl: string;
}): OneBotSegment[] {
  const rev = Math.max(1, Math.trunc(input.revisionNo));
  const heading = rev >= 2 ? `🔄 退回重交（第 ${rev} 版）待审` : '📋 新投稿待审';
  const ticketCode = formatSubmissionTicketCode(input.submissionId);
  const safeTitle = sanitizeOneBotInlineText(input.title, 80);
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const safeAuthor = sanitizeOneBotInlineText(input.authorDisplayName, 40) || '同学';
  const authorLine = input.isAnonymous ? `${safeAuthor}（匿名署名）` : safeAuthor;

  const lines = [
    heading,
    `• 工单：${ticketCode}`,
    `• 标题：《${safeTitle}》`,
    `• 类型：${typeLabel}`,
    `• 投稿人：${authorLine}`,
  ];
  if (input.attachmentCount > 0) {
    lines.push(`• 附件：${Math.trunc(input.attachmentCount)} 个`);
  }
  lines.push(`• 审核直达：${input.reviewUrl}`);

  return [onebotText(lines.join('\n'))];
}

type ClaimTargetResult = 'claimed' | 'already_settled' | 'in_flight';

async function claimDeliveryTarget(
  db: Sql,
  dedupeKey: string,
  targetKey: string,
): Promise<ClaimTargetResult> {
  const [existing] = await db.query<{ status: string }>(
    'SELECT status FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
    [dedupeKey, targetKey],
  );
  if (existing && (existing.status === 'sent' || existing.status === 'skipped')) {
    return 'already_settled';
  }
  const claimed = await db.query<{ attempts: number }>(
    `INSERT INTO bot_submission_deliveries(dedupe_key, target_key, status, attempts, updated_at)
     VALUES ($1, $2, 'pending', 1, now())
     ON CONFLICT (dedupe_key, target_key)
     DO UPDATE SET status = 'pending',
                   attempts = bot_submission_deliveries.attempts + 1,
                   updated_at = now()
     WHERE bot_submission_deliveries.status = 'failed'
        OR (
          bot_submission_deliveries.status = 'pending'
          AND bot_submission_deliveries.updated_at < now() - interval '25 seconds'
        )
     RETURNING attempts`,
    [dedupeKey, targetKey],
  );
  if (claimed.length > 0) {
    return 'claimed';
  }
  const [after] = await db.query<{ status: string }>(
    'SELECT status FROM bot_submission_deliveries WHERE dedupe_key = $1 AND target_key = $2',
    [dedupeKey, targetKey],
  );
  if (after && (after.status === 'sent' || after.status === 'skipped')) {
    return 'already_settled';
  }
  return 'in_flight';
}

async function markTargetSent(db: Sql, dedupeKey: string, targetKey: string): Promise<void> {
  await db.query(
    `UPDATE bot_submission_deliveries
     SET status = 'sent', delivered_at = now(), last_error = NULL, updated_at = now()
     WHERE dedupe_key = $1 AND target_key = $2`,
    [dedupeKey, targetKey],
  );
}

async function markTargetSkipped(
  db: Sql,
  dedupeKey: string,
  targetKey: string,
  reason: string,
): Promise<void> {
  await db.query(
    `UPDATE bot_submission_deliveries
     SET status = 'skipped', delivered_at = NULL, last_error = $3, updated_at = now()
     WHERE dedupe_key = $1 AND target_key = $2`,
    [dedupeKey, targetKey, reason.slice(0, 120)],
  );
}

async function markTargetFailed(
  db: Sql,
  dedupeKey: string,
  targetKey: string,
  reason: string,
): Promise<void> {
  await db.query(
    `UPDATE bot_submission_deliveries
     SET status = 'failed', delivered_at = NULL, last_error = $3, updated_at = now()
     WHERE dedupe_key = $1 AND target_key = $2`,
    [dedupeKey, targetKey, reason.slice(0, 120)],
  );
}

function getOneBotConfig(ctx: Context): OneBotClientConfig | null {
  if (!ctx.env.onebotHttpUrl) return null;
  return {
    baseUrl: ctx.env.onebotHttpUrl,
    accessToken: ctx.env.onebotAccessToken,
    timeoutMs: ctx.env.onebotTimeoutMs,
  };
}

async function resolveOneBotGroups(ctx: Context, mode: 'submission' | 'review'): Promise<string[]> {
  if (!ctx.env.onebotHttpUrl) return [];
  const column = mode === 'submission' ? 'submission_notify_enabled' : 'review_notify_enabled';
  const rows = await ctx.db.query<{
    external_group_id: string;
    status: string;
    enabled: boolean;
  }>(
    `SELECT g.external_group_id, g.status, g.${column} AS enabled
     FROM bot_groups g
     JOIN bot_clients c ON c.id = g.bot_client_id
     WHERE c.kind = 'onebot' AND c.status = 'active'
     ORDER BY g.id`,
  );

  const blockedOrMuted = new Set(
    rows.filter((r) => r.status !== 'active').map((r) => r.external_group_id),
  );
  const dbEnabled = rows
    .filter((r) => r.status === 'active' && r.enabled)
    .map((r) => r.external_group_id);
  const envConfigured =
    mode === 'submission' ? ctx.env.botSubmissionGroupIds : ctx.env.botReviewGroupIds;

  const unique = new Set<string>();
  for (const candidate of [...dbEnabled, ...envConfigured]) {
    const trimmed = candidate.trim();
    if (isValidQqNumericId(trimmed) && !blockedOrMuted.has(trimmed)) {
      unique.add(trimmed);
    }
  }
  return [...unique];
}

type QqOfficialGroupTarget = {
  groupId: string;
  externalGroupId: string;
  clientId: string;
  appId: string;
  secretEnc: string;
};

async function resolveQqOfficialGroups(
  ctx: Context,
  mode: 'submission' | 'review',
): Promise<QqOfficialGroupTarget[]> {
  const column = mode === 'submission' ? 'submission_notify_enabled' : 'review_notify_enabled';
  return ctx.db.query<QqOfficialGroupTarget>(
    `SELECT g.id AS "groupId",
            g.external_group_id AS "externalGroupId",
            c.id AS "clientId",
            c.qq_app_id AS "appId",
            c.qq_app_secret_enc AS "secretEnc"
     FROM bot_groups g
     JOIN bot_clients c ON c.id = g.bot_client_id
     WHERE c.kind = 'qq_official'
       AND c.status = 'active'
       AND c.qq_app_id IS NOT NULL
       AND c.qq_app_secret_enc IS NOT NULL
       AND g.status = 'active'
       AND g.${column} = true
     ORDER BY g.id`,
  );
}

async function resolveAuthorBoundOneBotQq(ctx: Context, userId: string): Promise<string | null> {
  const rows = await ctx.db.query<{ id: string; external_user_enc: string }>(
    `SELECT q.id, q.external_user_enc
     FROM qq_bindings q
     JOIN bot_clients c ON c.id = q.bot_client_id
     WHERE q.user_id = $1
       AND q.unbound_at IS NULL
       AND q.external_id_kind = 'qq_number'
       AND c.status = 'active'
     ORDER BY q.bound_at DESC, q.id DESC`,
    [userId],
  );
  for (const row of rows) {
    try {
      const decrypted = open(
        ctx.env,
        row.external_user_enc,
        `qq_bindings:${row.id}:external_user_enc`,
      ).trim();
      if (isValidQqNumericId(decrypted)) {
        return decrypted;
      }
    } catch {
      // Skip unreadable binding without crashing worker job
    }
  }
  return null;
}

function buildQqOfficialApprovedPayload(input: {
  title: string;
  type: SubmissionType;
  points: number;
  pageUrl: string;
  authorName: string | null;
}): QqSmartPayload {
  const safeTitle = cardText(input.title, 60);
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const points = Math.max(0, Math.trunc(input.points));
  const safeAuthor = input.authorName ? cardText(input.authorName, 24) : '';
  const hardBreak = '  \n';

  const lines = [
    ...(safeAuthor ? [`• **贡献者**：${safeAuthor}`] : []),
    `• **标题**：《${safeTitle}》`,
    `• **类型**：${typeLabel}`,
    `• **奖励**：+${points} 贡献值`,
  ];
  const body = `### 🎉 SCSWiki 新贡献已上线\n\n${lines.join(hardBreak)}`;
  const markdownWithLinks = `${body}\n\n> 📍 页面：${mdLink('打开上线页面', input.pageUrl)}`;
  const markdownSafe = `${body}\n\n> 💡 在 scswiki 点 com 查看最新收录内容`;
  const plainSafe = toQqSafeText(
    [
      safeAuthor
        ? `🎉 恭喜 ${safeAuthor}！投稿《${safeTitle}》已通过审核`
        : `🎉 新贡献《${safeTitle}》已通过审核`,
      `• 类型：${typeLabel}（+${points} 贡献值）`,
    ].join('\n'),
  );
  const keyboards = buildKeyboardPair(
    [
      { kind: 'url', label: '查看页面', url: input.pageUrl, style: 4 },
      { kind: 'cmd', label: '📚查资料', data: '/docs', style: 1 },
      { kind: 'cmd', label: '🏆看排行', data: '/rank', style: 0 },
    ],
    false,
  );
  return {
    markdownWithLinks,
    markdownSafe,
    plainSafe,
    ...keyboards,
  };
}

function buildQqOfficialReviewAlertPayload(input: {
  submissionId: string;
  revisionNo: number;
  title: string;
  type: SubmissionType;
  authorDisplayName: string;
  isAnonymous: boolean;
  attachmentCount: number;
  reviewUrl: string;
}): QqSmartPayload {
  const rev = Math.max(1, Math.trunc(input.revisionNo));
  const heading = rev >= 2 ? `🔄 退回重交（第 ${rev} 版）待审` : '📋 新投稿待审';
  const ticketCode = formatSubmissionTicketCode(input.submissionId);
  const safeTitle = cardText(input.title, 60);
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const safeAuthor = cardText(input.authorDisplayName, 24) || '同学';
  const authorText = input.isAnonymous ? `${safeAuthor}（匿名署名）` : safeAuthor;
  const hardBreak = '  \n';

  const lines = [
    `• **工单**：${ticketCode}`,
    `• **标题**：《${safeTitle}》`,
    `• **类型**：${typeLabel}`,
    `• **投稿人**：${authorText}`,
    ...(input.attachmentCount > 0 ? [`• **附件**：${Math.trunc(input.attachmentCount)} 个`] : []),
  ];
  const body = `### ${heading}\n\n${lines.join(hardBreak)}`;
  const markdownWithLinks = `${body}\n\n> 🛠️ ${mdLink('打开审核台审阅工单', input.reviewUrl)}`;
  const markdownSafe = `${body}\n\n> 🛠️ 请登录 SCSWiki 内容审核台处理`;
  const plainSafe = toQqSafeText(
    [
      heading,
      `• 工单：${ticketCode}`,
      `• 标题：《${safeTitle}》`,
      `• 类型：${typeLabel}`,
      `• 投稿人：${authorText}`,
      ...(input.attachmentCount > 0 ? [`• 附件：${Math.trunc(input.attachmentCount)} 个`] : []),
    ].join('\n'),
  );
  const keyboards = buildKeyboardPair(
    [
      { kind: 'url', label: '去审核台', url: input.reviewUrl, style: 4 },
      { kind: 'cmd', label: '查看指令', data: '/help', style: 0 },
    ],
    false,
  );
  return {
    markdownWithLinks,
    markdownSafe,
    plainSafe,
    ...keyboards,
  };
}

async function deliverToQqOfficialGroups(
  ctx: Context,
  dedupeKey: string,
  targets: readonly QqOfficialGroupTarget[],
  payload: QqSmartPayload,
  disableColumnOn40034105: 'submission_notify_enabled' | 'review_notify_enabled',
  respectQuietHours: boolean,
): Promise<{ sent: number; retryableFailures: number }> {
  if (targets.length === 0) return { sent: 0, retryableFailures: 0 };
  if (respectQuietHours) {
    const shanghaiHour = (new Date().getUTCHours() + 8) % 24;
    if (shanghaiHour < 8 || shanghaiHour >= 22) {
      return { sent: 0, retryableFailures: 0 };
    }
  }

  let sent = 0;
  let retryableFailures = 0;

  for (const target of targets) {
    const targetKey = `qq_official:group:${target.groupId}`;
    const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
    if (claimState === 'already_settled') {
      continue;
    }
    if (claimState === 'in_flight') {
      retryableFailures += 1;
      continue;
    }

    let secret: string;
    try {
      secret = open(ctx.env, target.secretEnc, `bot_clients:${target.clientId}:qq_app_secret_enc`);
    } catch {
      await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'qq_secret_invalid');
      continue;
    }

    try {
      await limit(ctx, 'qq.proactive.group', target.groupId, 20, 60);
      await limit(ctx, 'qq.proactive.daily', target.groupId, 1000, 86400);
    } catch {
      // Pre-send rate-limit or Redis failure: HTTP POST has not started, so mark retryable
      await markTargetFailed(ctx.db, dedupeKey, targetKey, 'qq_presend_rate_or_redis');
      retryableFailures += 1;
      continue;
    }

    try {
      const delivery = await sendQqProactiveGroup(target.appId, secret, target.externalGroupId, {
        ...payload,
        botClientId: target.clientId,
      });
      if (delivery.code === 0) {
        await markTargetSent(ctx.db, dedupeKey, targetKey);
        sent += 1;
      } else if (delivery.code === 40034105) {
        await ctx.db.query(
          `UPDATE bot_groups SET ${disableColumnOn40034105} = false WHERE id = $1`,
          [target.groupId],
        );
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'proactive_disabled_40034105');
      } else if (delivery.code >= 500 || delivery.code === 429) {
        await markTargetFailed(ctx.db, dedupeKey, targetKey, `qq_code_${delivery.code}`);
        retryableFailures += 1;
      } else {
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, `qq_rejected_${delivery.code}`);
      }
    } catch {
      // Proactive QQ Official POST has no provider idempotency token; mark skipped on uncertain transport drop
      await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'qq_transport_uncertain');
    }
  }

  return { sent, retryableFailures };
}

/**
 * Outbox handler for `bot.submission_status`.
 * NOTE: By strict privacy architecture, `moderation_reviews.note_to_author` is NEVER queried here,
 * making accidental disclosure of rejection/revision reasons to QQ groups structurally impossible.
 */
export async function runSubmissionStatusNotify(
  ctx: Context,
  submissionId: string,
  revisionNo: number,
  action: SubmissionModerationNotifyAction,
): Promise<void> {
  if (!ctx.env.botSubmissionNotifyEnabled) return;
  if (!submissionId || !Number.isInteger(revisionNo) || revisionNo < 1) return;

  const [row] = await ctx.db.query<{
    id: string;
    type: SubmissionType;
    status: string;
    title: string;
    page_path: string | null;
    credit_mode: 'public' | 'anonymous';
    awarded_points: number | null;
    current_revision_no: number;
    author_id: string;
    author_handle: string;
    author_display_name: string;
    author_status: string;
    is_profile_public: boolean;
    qq_group_notify_enabled: boolean;
    revoked_or_hidden: boolean;
  }>(
    `SELECT s.id,
            s.type,
            s.status,
            s.title,
            s.page_path,
            s.credit_mode,
            s.awarded_points,
            s.current_revision_no,
            u.id AS author_id,
            u.handle AS author_handle,
            u.display_name AS author_display_name,
            u.status AS author_status,
            u.is_profile_public,
            u.qq_group_notify_enabled,
            EXISTS (
              SELECT 1 FROM knowledge_patches kp
              WHERE kp.submission_id = s.id AND (kp.status = 'revoked' OR kp.page_source = '')
            ) AS revoked_or_hidden
     FROM submissions s
     JOIN users u ON u.id = scs_effective_user(s.author_user_id)
     WHERE s.id = $1`,
    [submissionId],
  );
  if (!row) return;

  const dedupeKey = `status:${submissionId}:${revisionNo}:${action}`;
  const onebotConfig = getOneBotConfig(ctx);
  const boundQq = await resolveAuthorBoundOneBotQq(ctx, row.author_id);
  const contributionsUrl = buildContributionsUrl(ctx.env.siteOrigin);

  // 1. Direct Rejection (`reject`): NEVER send to ANY public QQ group!
  if (action === 'reject') {
    if (row.status !== 'rejected') return;
    if (!onebotConfig || !boundQq || row.author_status !== 'active') {
      return;
    }
    const targetKey = `onebot:private:${boundQq}`;
    const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
    if (claimState === 'already_settled') {
      return;
    }
    if (claimState === 'in_flight') {
      throw new Error('rejected_private_delivery_in_flight');
    }
    const segments = buildRejectedPrivateOneBotSegments({
      title: row.title,
      contributionsUrl,
    });
    const outcome = await sendOneBotPrivateMsg(onebotConfig, boundQq, segments);
    if (outcome.ok) {
      await markTargetSent(ctx.db, dedupeKey, targetKey);
      await ctx.db.query(
        `UPDATE notifications
         SET bot_delivered_at = now()
         WHERE dedupe_key = $1 AND bot_delivered_at IS NULL`,
        [`submission.rejected:${submissionId}`],
      );
    } else {
      // Quietly fall back to existing web inbox notification without throwing or retrying
      await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
    }
    return;
  }

  // 2. Changes Requested (`request_changes`): Lightweight `@author` ONLY when bound, public credit, and opted-in; ZERO noteToAuthor!
  if (action === 'request_changes') {
    if (row.status !== 'changes_requested' || row.current_revision_no !== revisionNo) {
      return;
    }
    const canRemindInGroup = Boolean(
      onebotConfig &&
      boundQq &&
      row.credit_mode === 'public' &&
      row.author_status === 'active' &&
      row.qq_group_notify_enabled,
    );
    if (!canRemindInGroup || !onebotConfig || !boundQq) {
      return;
    }

    const onebotGroups = await resolveOneBotGroups(ctx, 'submission');
    if (onebotGroups.length === 0) return;

    const segments = buildChangesRequestedOneBotSegments({
      title: row.title,
      contributionsUrl,
      mentionQq: boundQq,
    });

    let retryableFailures = 0;
    for (const groupId of onebotGroups) {
      const targetKey = `onebot:group:${groupId}`;
      const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
      if (claimState === 'already_settled') {
        continue;
      }
      if (claimState === 'in_flight') {
        retryableFailures += 1;
        continue;
      }
      const outcome = await sendOneBotGroupMsg(onebotConfig, groupId, segments);
      if (outcome.ok) {
        await markTargetSent(ctx.db, dedupeKey, targetKey);
      } else if (outcome.retryable) {
        await markTargetFailed(ctx.db, dedupeKey, targetKey, outcome.reason);
        retryableFailures += 1;
      } else {
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
      }
    }

    if (retryableFailures > 0) {
      throw new Error('onebot_group_delivery_retryable');
    }
    return;
  }

  // 3. Approved (`approve`): Public celebration to enabled groups; respect anonymity, profile privacy, and QQ @ toggle!
  if (action === 'approve') {
    if (row.status !== 'approved' || row.revoked_or_hidden) return;

    const pageUrl = buildSubmissionPageUrl(ctx.env.siteOrigin, row.page_path);
    const points = row.awarded_points ?? 0;
    const allowPublicCredit =
      row.credit_mode === 'public' &&
      row.author_status === 'active' &&
      row.is_profile_public &&
      row.qq_group_notify_enabled &&
      !isReviewOnlyHandle(ctx, row.author_handle);

    const mentionQq = allowPublicCredit ? boundQq : null;
    let retryableFailures = 0;
    let sentMentionToGroup = false;

    if (onebotConfig) {
      const onebotGroups = await resolveOneBotGroups(ctx, 'submission');
      if (onebotGroups.length > 0) {
        const segments = buildApprovedOneBotSegments({
          title: row.title,
          type: row.type,
          points,
          pageUrl,
          mentionQq,
        });
        for (const groupId of onebotGroups) {
          const targetKey = `onebot:group:${groupId}`;
          const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
          if (claimState === 'already_settled') {
            continue;
          }
          if (claimState === 'in_flight') {
            retryableFailures += 1;
            continue;
          }
          const outcome = await sendOneBotGroupMsg(onebotConfig, groupId, segments);
          if (outcome.ok) {
            await markTargetSent(ctx.db, dedupeKey, targetKey);
            if (mentionQq) sentMentionToGroup = true;
          } else if (outcome.retryable) {
            await markTargetFailed(ctx.db, dedupeKey, targetKey, outcome.reason);
            retryableFailures += 1;
          } else {
            await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
          }
        }
      }
    }

    const qqOfficialGroups = await resolveQqOfficialGroups(ctx, 'submission');
    if (qqOfficialGroups.length > 0) {
      const qqPayload = buildQqOfficialApprovedPayload({
        title: row.title,
        type: row.type,
        points,
        pageUrl,
        authorName: allowPublicCredit ? row.author_display_name : null,
      });
      const qqOutcome = await deliverToQqOfficialGroups(
        ctx,
        dedupeKey,
        qqOfficialGroups,
        qqPayload,
        'submission_notify_enabled',
        true,
      );
      retryableFailures += qqOutcome.retryableFailures;
    }

    if (sentMentionToGroup) {
      await ctx.db.query(
        `UPDATE notifications
         SET bot_delivered_at = now()
         WHERE dedupe_key = $1 AND bot_delivered_at IS NULL`,
        [`submission.approved:${submissionId}`],
      );
    }

    if (retryableFailures > 0) {
      throw new Error('approved_group_delivery_retryable');
    }
  }
}

/**
 * Outbox handler for `bot.review_alert`.
 * Sends concise pending-review notifications to configured maintainer review groups
 * on initial submission (`revisionNo = 1`) and resubmission (`revisionNo >= 2`).
 * Never reads or transmits submission body, notes, or attachment contents.
 */
export async function runMaintainerReviewAlert(
  ctx: Context,
  submissionId: string,
  revisionNo: number,
): Promise<void> {
  if (!submissionId || !Number.isInteger(revisionNo) || revisionNo < 1) return;

  const onebotConfig = getOneBotConfig(ctx);
  const [onebotGroups, qqOfficialGroups] = await Promise.all([
    resolveOneBotGroups(ctx, 'review'),
    resolveQqOfficialGroups(ctx, 'review'),
  ]);

  if ((!onebotConfig || onebotGroups.length === 0) && qqOfficialGroups.length === 0) {
    return;
  }

  const [row] = await ctx.db.query<{
    id: string;
    type: SubmissionType;
    status: string;
    credit_mode: 'public' | 'anonymous';
    revision_no: number;
    title: string;
    attachment_count: number;
    author_display_name: string;
  }>(
    `SELECT s.id,
            s.type,
            s.status,
            s.credit_mode,
            r.revision_no,
            r.title,
            cardinality(r.attachment_ids)::int AS attachment_count,
            u.display_name AS author_display_name
     FROM submission_revisions r
     JOIN submissions s ON s.id = r.submission_id
     JOIN users u ON u.id = scs_effective_user(s.author_user_id)
     WHERE r.submission_id = $1 AND r.revision_no = $2`,
    [submissionId, revisionNo],
  );
  if (!row) return;
  if (row.status === 'withdrawn') return;

  const dedupeKey = `review:${submissionId}:${revisionNo}`;
  const reviewUrl = buildReviewItemUrl(ctx.env.siteOrigin, row.id);
  let retryableFailures = 0;

  if (onebotConfig && onebotGroups.length > 0) {
    const segments = buildMaintainerReviewAlertOneBotSegments({
      submissionId: row.id,
      revisionNo: row.revision_no,
      title: row.title,
      type: row.type,
      authorDisplayName: row.author_display_name,
      isAnonymous: row.credit_mode === 'anonymous',
      attachmentCount: row.attachment_count,
      reviewUrl,
    });

    for (const groupId of onebotGroups) {
      const targetKey = `onebot:group:${groupId}`;
      const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
      if (claimState === 'already_settled') {
        continue;
      }
      if (claimState === 'in_flight') {
        retryableFailures += 1;
        continue;
      }
      const outcome = await sendOneBotGroupMsg(onebotConfig, groupId, segments);
      if (outcome.ok) {
        await markTargetSent(ctx.db, dedupeKey, targetKey);
      } else if (outcome.retryable) {
        await markTargetFailed(ctx.db, dedupeKey, targetKey, outcome.reason);
        retryableFailures += 1;
      } else {
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
      }
    }
  }

  if (qqOfficialGroups.length > 0) {
    const qqPayload = buildQqOfficialReviewAlertPayload({
      submissionId: row.id,
      revisionNo: row.revision_no,
      title: row.title,
      type: row.type,
      authorDisplayName: row.author_display_name,
      isAnonymous: row.credit_mode === 'anonymous',
      attachmentCount: row.attachment_count,
      reviewUrl,
    });
    const qqOutcome = await deliverToQqOfficialGroups(
      ctx,
      dedupeKey,
      qqOfficialGroups,
      qqPayload,
      'review_notify_enabled',
      false,
    );
    retryableFailures += qqOutcome.retryableFailures;
  }

  if (retryableFailures > 0) {
    throw new Error('review_alert_delivery_retryable');
  }
}
