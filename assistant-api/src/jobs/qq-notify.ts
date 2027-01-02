import { createHash } from 'node:crypto';
import { assertQqSafe, toQqSafeText, type SubmissionType } from '@scswiki/shared';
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
import {
  QqAuthTransportError,
  classifyQqProactiveCode,
  sendQqProactiveGroup,
  sendQqProactiveUser,
  type QqSmartPayload,
} from '../integrations/qq-official';
import { open } from '../lib/crypto-box';
import { sendMail } from '../lib/mailer';
import {
  buildAuthorSubmissionStatusEmail,
  buildMaintainerReviewAlertEmail,
  canSendReviewEmails,
  isDeliverableRealEmail,
} from './review-email';

export type SubmissionModerationNotifyAction = 'approve' | 'request_changes' | 'reject';

const SUBMISSION_TYPE_LABELS: Record<SubmissionType, string> = {
  course_material: '补充课程资料',
  page_revision: '修订现有词条',
  quick_fix: '快速纠错',
  event_entry: '竞赛与活动',
  faq_guide: '补充问答/指南',
};

const SUBMISSION_EDIT_SLUGS: Record<SubmissionType, string> = {
  course_material: 'material',
  event_entry: 'event',
  page_revision: 'revise',
  faq_guide: 'faq',
  quick_fix: 'fix',
};

const QQ_SAFE_OPENID_RE = /^[A-Za-z0-9_-]{4,128}$/;

export function isValidQqOpenId(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && QQ_SAFE_OPENID_RE.test(candidate);
}

/**
 * Formats an official QQ Bot v2 group Markdown `@user` tag (`msg_type = 2` only).
 * Per official QQ Bot docs (`text-chain.html` / `markdown.html`), group `@` MUST use
 * `<qqbot-at-user id="<member_openid>" />` (legacy `<@openid>` is deprecated and triggers
 * "升级版本后可用" in QQ group clients, and `msg_type = 0` plain text does not support group `@`).
 */
export function formatQqOfficialGroupAtTag(memberOpenId?: string | null): string {
  return memberOpenId && isValidQqOpenId(memberOpenId)
    ? `<qqbot-at-user id="${memberOpenId}" />`
    : '';
}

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

export function buildContributionDetailUrl(
  siteOrigin: string | undefined,
  submissionId: string,
): string {
  return `${normalizeSiteOrigin(siteOrigin)}/account/contribution?id=${encodeURIComponent(submissionId)}`;
}

export function buildContributionEditUrl(
  siteOrigin: string | undefined,
  type: SubmissionType,
  submissionId: string,
): string {
  const slug = SUBMISSION_EDIT_SLUGS[type] ?? 'faq';
  return `${normalizeSiteOrigin(siteOrigin)}/contribute/${slug}?draft=${encodeURIComponent(submissionId)}`;
}

export function buildDeterministicEmailMessageId(
  dedupeKey: string,
  targetKey: string,
  siteOrigin?: string,
): string {
  const digest = createHash('sha256')
    .update(`${dedupeKey}:${targetKey}`)
    .digest('hex')
    .slice(0, 32);
  let domain = 'scswiki.com';
  try {
    const candidate = new URL(normalizeSiteOrigin(siteOrigin)).hostname.toLowerCase();
    if (/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(candidate)) {
      domain = candidate;
    }
  } catch {
    domain = 'scswiki.com';
  }
  return `<scswiki-${digest}@${domain}>`;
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
      ` 你提交的《${safeTitle}》收到了审核修改意见，请前往 ${input.contributionsUrl} 查看并在原工单修改重交。`,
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
          AND bot_submission_deliveries.updated_at < now() - interval '45 seconds'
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

export async function resolveOneBotGroups(
  ctx: Context,
  mode: 'submission' | 'review',
): Promise<string[]> {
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

export type QqOfficialGroupTarget = {
  groupId: string;
  externalGroupId: string;
  clientId: string;
  appId: string;
  secretEnc: string;
};

export async function resolveQqOfficialGroups(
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

export async function resolveUserBoundOneBotQq(
  ctx: Context,
  userId: string,
): Promise<string | null> {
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

export type QqOfficialAuthorGroupBinding = {
  hasAnyBinding: boolean;
  memberOpenId: string | null;
  maskedId: string | null;
};

export async function resolveUserQqOfficialBindingsByClient(
  ctx: Context,
  userId: string,
): Promise<Map<string, QqOfficialAuthorGroupBinding>> {
  const rows = await ctx.db.query<{
    id: string;
    bot_client_id: string;
    external_id_kind: 'member_openid' | 'user_openid';
    external_user_enc: string;
    external_user_masked: string;
  }>(
    `SELECT q.id,
            q.bot_client_id,
            q.external_id_kind,
            q.external_user_enc,
            q.external_user_masked
     FROM qq_bindings q
     JOIN bot_clients c ON c.id = q.bot_client_id
     WHERE q.user_id = $1
       AND q.unbound_at IS NULL
       AND q.platform = 'qq_official'
       AND q.external_id_kind IN ('member_openid', 'user_openid')
       AND c.kind = 'qq_official'
       AND c.status = 'active'
     ORDER BY (q.external_id_kind = 'member_openid') DESC, q.bound_at DESC, q.id DESC`,
    [userId],
  );

  const byClient = new Map<string, QqOfficialAuthorGroupBinding>();
  for (const row of rows) {
    let decrypted = '';
    try {
      decrypted = open(
        ctx.env,
        row.external_user_enc,
        `qq_bindings:${row.id}:external_user_enc`,
      ).trim();
    } catch {
      continue;
    }
    if (!decrypted) continue;

    const current = byClient.get(row.bot_client_id) ?? {
      hasAnyBinding: false,
      memberOpenId: null,
      maskedId: null,
    };
    current.hasAnyBinding = true;
    current.maskedId ??= row.external_user_masked;
    if (
      row.external_id_kind === 'member_openid' &&
      !current.memberOpenId &&
      isValidQqOpenId(decrypted)
    ) {
      current.memberOpenId = decrypted;
      current.maskedId = row.external_user_masked;
    }
    byClient.set(row.bot_client_id, current);
  }
  return byClient;
}

export type QqOfficialC2cTarget = {
  userId: string;
  clientId: string;
  appId: string;
  secretEnc: string;
  userOpenId: string;
  maskedId: string;
};

export async function resolveUserQqOfficialC2cTarget(
  ctx: Context,
  userId: string,
): Promise<QqOfficialC2cTarget | null> {
  const rows = await ctx.db.query<{
    id: string;
    bot_client_id: string;
    external_user_enc: string;
    external_user_masked: string;
    qq_app_id: string;
    qq_app_secret_enc: string;
  }>(
    `SELECT q.id,
            q.bot_client_id,
            q.external_user_enc,
            q.external_user_masked,
            c.qq_app_id,
            c.qq_app_secret_enc
     FROM qq_bindings q
     JOIN bot_clients c ON c.id = q.bot_client_id
     WHERE q.user_id = $1
       AND q.unbound_at IS NULL
       AND q.platform = 'qq_official'
       AND q.external_id_kind = 'user_openid'
       AND c.kind = 'qq_official'
       AND c.status = 'active'
       AND c.qq_app_id IS NOT NULL
       AND c.qq_app_secret_enc IS NOT NULL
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
      if (decrypted) {
        return {
          userId,
          clientId: row.bot_client_id,
          appId: row.qq_app_id,
          secretEnc: row.qq_app_secret_enc,
          userOpenId: decrypted,
          maskedId: row.external_user_masked,
        };
      }
    } catch {
      // Skip unreadable binding row
    }
  }
  return null;
}

export async function resolveUserDeliverableEmail(db: Sql, userId: string): Promise<string | null> {
  const rows = await db.query<{ email_normalized: string }>(
    `SELECT email_normalized
     FROM user_identities
     WHERE user_id = $1
       AND email_normalized IS NOT NULL
       AND email_verified_at IS NOT NULL
     ORDER BY (provider = 'email') DESC, last_used_at DESC NULLS LAST, linked_at DESC, id DESC`,
    [userId],
  );
  for (const row of rows) {
    if (isDeliverableRealEmail(row.email_normalized)) {
      return row.email_normalized.normalize('NFKC').trim().toLowerCase();
    }
  }
  return null;
}

async function resolveActiveMaintainerIds(
  ctx: Context,
  excludeAuthorId: string,
): Promise<string[]> {
  const rows = await ctx.db.query<{ id: string; handle: string }>(
    `SELECT id, handle
     FROM users
     WHERE status = 'active'
       AND role IN ('reviewer', 'admin')
       AND id <> $1
     ORDER BY id ASC`,
    [excludeAuthorId],
  );
  return rows.filter((r) => !isReviewOnlyHandle(ctx, r.handle)).map((r) => r.id);
}

export function buildQqOfficialApprovedPayload(input: {
  title: string;
  type: SubmissionType;
  points: number;
  pageUrl: string;
  authorName: string | null;
  memberOpenId?: string | null;
}): QqSmartPayload {
  const safeTitle = cardText(input.title, 60);
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const points = Math.max(0, Math.trunc(input.points));
  const safeAuthor = input.authorName ? cardText(input.authorName, 24) : '';
  const atTag = safeAuthor ? formatQqOfficialGroupAtTag(input.memberOpenId) : '';
  const contributorDisplay = atTag ? `${atTag} ${safeAuthor}` : safeAuthor;
  const hardBreak = '  \n';

  const lines = [
    ...(contributorDisplay ? [`• **贡献者**：${contributorDisplay}`] : []),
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
  assertQqSafe({
    markdown: markdownSafe,
    plainSafe,
    keyboard: keyboards.keyboardCommandsOnly,
  });
  return {
    markdownWithLinks,
    markdownSafe,
    plainSafe,
    ...keyboards,
  };
}

export function buildQqOfficialChangesRequestedPayload(input: {
  title: string;
  authorName: string;
  memberOpenId?: string | null;
  contributionsUrl: string;
}): QqSmartPayload {
  const safeTitle = cardText(input.title, 60) || '未命名投稿';
  const safeAuthor = cardText(input.authorName, 24) || '同学';
  const atTag = formatQqOfficialGroupAtTag(input.memberOpenId);
  const markdownMention = atTag ? `${atTag} ` : '';
  const hardBreak = '  \n';

  const lines = [
    `• **提醒同学**：${markdownMention}${safeAuthor}`,
    `• **标题**：《${safeTitle}》`,
    '• **进度**：收到审核修改意见，请在原工单修改后重新提交',
  ];
  const body = `### 📝 投稿待修改提醒\n\n${lines.join(hardBreak)}`;
  const markdownWithLinks = `${body}\n\n> 📍 操作指引：${mdLink('查看该工单详情并在原单修改重交', input.contributionsUrl)}`;
  const markdownSafe = `${body}\n\n> 💡 请登录 scswiki 点 com 前往站内「我的贡献」打开原工单查看意见并修改重交`;
  const plainSafe = toQqSafeText(
    [
      `📝 投稿修改提醒：${safeAuthor} 同学，你提交的《${safeTitle}》有审核修改意见。`,
      '• 请前往 scswiki 点 com 站内「我的贡献」在原工单查看详情并修改重交。',
    ].join('\n'),
  );
  const keyboards = buildKeyboardPair(
    [
      { kind: 'url', label: '查看工单', url: input.contributionsUrl, style: 4 },
      { kind: 'cmd', label: '我的名片', data: '/me', style: 1 },
      { kind: 'cmd', label: '查看指令', data: '/help', style: 0 },
    ],
    false,
  );
  assertQqSafe({
    markdown: markdownSafe,
    plainSafe,
    keyboard: keyboards.keyboardCommandsOnly,
  });
  return {
    markdownWithLinks,
    markdownSafe,
    plainSafe,
    ...keyboards,
  };
}

export function buildQqOfficialRejectedPrivatePayload(input: {
  title: string;
  contributionsUrl: string;
}): QqSmartPayload {
  const safeTitle = cardText(input.title, 60) || '未命名投稿';
  const hardBreak = '  \n';
  const lines = [
    `• **标题**：《${safeTitle}》`,
    '• **状态**：未通过本次审核，请前往站内「我的贡献」查看详情',
  ];
  const body = `### 📬 投稿审核状态通知\n\n${lines.join(hardBreak)}`;
  const markdownWithLinks = `${body}\n\n> 📍 ${mdLink('打开站内「我的贡献」查看详情', input.contributionsUrl)}`;
  const markdownSafe = `${body}\n\n> 💡 请登录 scswiki 点 com 前往「个人中心 › 我的贡献」查看站内详情`;
  const plainSafe = toQqSafeText(
    [
      '📬 投稿审核状态通知',
      `你提交的《${safeTitle}》未通过本次审核，请登录 scswiki 点 com 前往站内「我的贡献」查看详情。`,
    ].join('\n'),
  );
  const keyboards = buildKeyboardPair(
    [
      { kind: 'url', label: '我的贡献', url: input.contributionsUrl, style: 4 },
      { kind: 'cmd', label: '我的名片', data: '/me', style: 1 },
    ],
    true,
  );
  assertQqSafe({
    markdown: markdownSafe,
    plainSafe,
    keyboard: keyboards.keyboardCommandsOnly,
  });
  return {
    markdownWithLinks,
    markdownSafe,
    plainSafe,
    ...keyboards,
  };
}

export function buildQqOfficialReviewAlertPayload(input: {
  submissionId: string;
  revisionNo: number;
  title: string;
  type: SubmissionType;
  authorDisplayName: string;
  isAnonymous: boolean;
  attachmentCount: number;
  reviewUrl: string;
  isC2C?: boolean;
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
    Boolean(input.isC2C),
  );
  assertQqSafe({
    markdown: markdownSafe,
    plainSafe,
    keyboard: keyboards.keyboardCommandsOnly,
  });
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
  payloadOrFactory: QqSmartPayload | ((target: QqOfficialGroupTarget) => QqSmartPayload | null),
  disableColumnOn40034105: 'submission_notify_enabled' | 'review_notify_enabled',
): Promise<{ sent: number; retryableFailures: number }> {
  if (targets.length === 0) return { sent: 0, retryableFailures: 0 };

  let sent = 0;
  let retryableFailures = 0;

  for (const target of targets) {
    const payload =
      typeof payloadOrFactory === 'function' ? payloadOrFactory(target) : payloadOrFactory;
    if (!payload) {
      continue;
    }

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
      const classified = classifyQqProactiveCode(delivery.code);
      if (classified.kind === 'ok') {
        await markTargetSent(ctx.db, dedupeKey, targetKey);
        sent += 1;
      } else if (classified.kind === 'proactive_disabled') {
        await ctx.db.query(
          `UPDATE bot_groups SET ${disableColumnOn40034105} = false WHERE id = $1`,
          [target.groupId],
        );
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, classified.reason);
      } else if (classified.retryable) {
        await markTargetFailed(ctx.db, dedupeKey, targetKey, classified.reason);
        retryableFailures += 1;
      } else {
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, classified.reason);
      }
    } catch (error) {
      if (error instanceof QqAuthTransportError) {
        await markTargetFailed(ctx.db, dedupeKey, targetKey, 'qq_auth_transport_retryable');
        retryableFailures += 1;
      } else {
        // Proactive QQ Official POST has no provider idempotency token; mark skipped on uncertain transport drop
        await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'qq_transport_uncertain');
      }
    }
  }

  return { sent, retryableFailures };
}

async function deliverToQqOfficialC2cTarget(
  ctx: Context,
  dedupeKey: string,
  target: QqOfficialC2cTarget,
  payload: QqSmartPayload,
): Promise<{ sent: boolean; retryableFailure: boolean }> {
  const targetKey = `qq_official:dm:${target.userId}`;
  const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
  if (claimState === 'already_settled') {
    return { sent: false, retryableFailure: false };
  }
  if (claimState === 'in_flight') {
    return { sent: false, retryableFailure: true };
  }

  try {
    await limit(ctx, 'qq.proactive.user', target.userId, 20, 60);
    await limit(ctx, 'qq.proactive.user.daily', target.userId, 1000, 86400);
  } catch {
    await markTargetFailed(ctx.db, dedupeKey, targetKey, 'qq_presend_rate_or_redis');
    return { sent: false, retryableFailure: true };
  }

  try {
    const delivery = await sendQqProactiveUser(
      ctx,
      {
        id: target.clientId,
        qqAppId: target.appId,
        qqAppSecretEnc: target.secretEnc,
      },
      target.userOpenId,
      payload,
    );
    const classified = classifyQqProactiveCode(delivery.code);
    if (classified.kind === 'ok') {
      await markTargetSent(ctx.db, dedupeKey, targetKey);
      return { sent: true, retryableFailure: false };
    }
    if (classified.retryable) {
      await markTargetFailed(ctx.db, dedupeKey, targetKey, classified.reason);
      return { sent: false, retryableFailure: true };
    }
    await markTargetSkipped(ctx.db, dedupeKey, targetKey, classified.reason);
    return { sent: false, retryableFailure: false };
  } catch (error) {
    if (error instanceof QqAuthTransportError) {
      await markTargetFailed(ctx.db, dedupeKey, targetKey, 'qq_auth_transport_retryable');
      return { sent: false, retryableFailure: true };
    }
    if (error instanceof Error && error.message === 'QQ authentication failed') {
      await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'qq_auth_failed');
      return { sent: false, retryableFailure: false };
    }
    await markTargetSkipped(ctx.db, dedupeKey, targetKey, 'qq_transport_uncertain');
    return { sent: false, retryableFailure: false };
  }
}

/**
 * Isolated author email sender for `bot.submission_status`.
 * Only reads `note_to_author` (NEVER `internal_note`) for private delivery to the author's own verified email,
 * and never exposes it to any QQ group or QQ DM caller.
 */
async function deliverAuthorSubmissionStatusEmail(
  ctx: Context,
  dedupeKey: string,
  input: {
    submissionId: string;
    revisionNo: number;
    action: SubmissionModerationNotifyAction;
    title: string;
    type: SubmissionType;
    points: number;
    pageUrl: string;
    contributionsUrl: string;
    detailUrl?: string;
    editUrl?: string;
    authorId: string;
    authorDisplayName: string;
    authorStatus: string;
  },
): Promise<{ sent: boolean; retryableFailure: boolean }> {
  if (!canSendReviewEmails(ctx.env) || input.authorStatus !== 'active') {
    return { sent: false, retryableFailure: false };
  }
  const authorEmail = await resolveUserDeliverableEmail(ctx.db, input.authorId);
  if (!authorEmail) {
    return { sent: false, retryableFailure: false };
  }

  const targetKey = `email:author:${input.authorId}`;
  const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
  if (claimState === 'already_settled') {
    return { sent: false, retryableFailure: false };
  }
  if (claimState === 'in_flight') {
    return { sent: false, retryableFailure: true };
  }

  const [reviewRow] = await ctx.db.query<{ note_to_author: string | null }>(
    `SELECT note_to_author
     FROM moderation_reviews
     WHERE submission_id = $1 AND revision_no = $2 AND action = $3
     ORDER BY created_at DESC
     LIMIT 1`,
    [input.submissionId, input.revisionNo, input.action],
  );

  const mail = buildAuthorSubmissionStatusEmail({
    to: authorEmail,
    action: input.action,
    ticketCode: formatSubmissionTicketCode(input.submissionId),
    revisionNo: input.revisionNo,
    title: input.title,
    type: input.type,
    authorDisplayName: input.authorDisplayName,
    points: input.points,
    pageUrl: input.pageUrl,
    contributionsUrl: input.contributionsUrl,
    ...(input.detailUrl ? { detailUrl: input.detailUrl } : {}),
    ...(input.editUrl ? { editUrl: input.editUrl } : {}),
    noteToAuthor: reviewRow?.note_to_author ?? null,
    siteOrigin: ctx.env.siteOrigin,
    messageId: buildDeterministicEmailMessageId(dedupeKey, targetKey, ctx.env.siteOrigin),
  });

  try {
    await sendMail(ctx.env, mail);
    await markTargetSent(ctx.db, dedupeKey, targetKey);
    return { sent: true, retryableFailure: false };
  } catch {
    await markTargetFailed(ctx.db, dedupeKey, targetKey, 'smtp_send_failed');
    return { sent: false, retryableFailure: true };
  }
}

/**
 * Outbox handler for `bot.submission_status`.
 * NOTE: By strict privacy architecture, `moderation_reviews.note_to_author` is NEVER queried here
 * for any QQ group or QQ DM channel, making accidental disclosure of rejection/revision reasons
 * to QQ groups structurally impossible.
 */
export async function runSubmissionStatusNotify(
  ctx: Context,
  submissionId: string,
  revisionNo: number,
  action: SubmissionModerationNotifyAction,
): Promise<void> {
  const qqEnabled = ctx.env.botSubmissionNotifyEnabled;
  const emailEnabled = canSendReviewEmails(ctx.env);
  if (!qqEnabled && !emailEnabled) return;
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
  const onebotConfig = qqEnabled ? getOneBotConfig(ctx) : null;
  const boundQq = qqEnabled ? await resolveUserBoundOneBotQq(ctx, row.author_id) : null;
  const contributionsUrl = buildContributionsUrl(ctx.env.siteOrigin);
  const detailUrl = buildContributionDetailUrl(ctx.env.siteOrigin, row.id);
  const editUrl = buildContributionEditUrl(ctx.env.siteOrigin, row.type, row.id);
  const pageUrl = buildSubmissionPageUrl(ctx.env.siteOrigin, row.page_path);
  const points = row.awarded_points ?? 0;

  // 1. Direct Rejection (`reject`): NEVER send to ANY public QQ group!
  if (action === 'reject') {
    if (row.status !== 'rejected') return;
    let retryableFailures = 0;
    let botDelivered = false;

    if (qqEnabled && row.author_status === 'active') {
      if (onebotConfig && boundQq) {
        const targetKey = `onebot:private:${boundQq}`;
        const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
        if (claimState === 'in_flight') {
          retryableFailures += 1;
        } else if (claimState === 'claimed') {
          const segments = buildRejectedPrivateOneBotSegments({
            title: row.title,
            contributionsUrl,
          });
          const outcome = await sendOneBotPrivateMsg(onebotConfig, boundQq, segments);
          if (outcome.ok) {
            await markTargetSent(ctx.db, dedupeKey, targetKey);
            botDelivered = true;
          } else {
            // Quietly fall back to existing web inbox & email notification without throwing or retrying
            await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
          }
        }
      }

      const c2cTarget = await resolveUserQqOfficialC2cTarget(ctx, row.author_id);
      if (c2cTarget) {
        const c2cPayload = buildQqOfficialRejectedPrivatePayload({
          title: row.title,
          contributionsUrl,
        });
        const c2cOutcome = await deliverToQqOfficialC2cTarget(
          ctx,
          dedupeKey,
          c2cTarget,
          c2cPayload,
        );
        if (c2cOutcome.sent) botDelivered = true;
        if (c2cOutcome.retryableFailure) retryableFailures += 1;
      }

      if (botDelivered) {
        await ctx.db.query(
          `UPDATE notifications
           SET bot_delivered_at = now()
           WHERE dedupe_key = $1 AND bot_delivered_at IS NULL`,
          [`submission.rejected:${submissionId}`],
        );
      }
    }

    const emailOutcome = await deliverAuthorSubmissionStatusEmail(ctx, dedupeKey, {
      submissionId,
      revisionNo,
      action,
      title: row.title,
      type: row.type,
      points,
      pageUrl,
      contributionsUrl,
      authorId: row.author_id,
      authorDisplayName: row.author_display_name,
      authorStatus: row.author_status,
    });
    if (emailOutcome.retryableFailure) retryableFailures += 1;

    if (retryableFailures > 0) {
      throw new Error('rejected_delivery_retryable');
    }
    return;
  }

  // 2. Changes Requested (`request_changes`): Lightweight `@author` ONLY when bound, public credit, and opted-in; ZERO noteToAuthor in groups!
  if (action === 'request_changes') {
    if (row.status !== 'changes_requested' || row.current_revision_no !== revisionNo) {
      return;
    }

    let retryableFailures = 0;

    if (qqEnabled) {
      const canRemindOneBotInGroup = Boolean(
        onebotConfig &&
        boundQq &&
        row.credit_mode === 'public' &&
        row.author_status === 'active' &&
        row.is_profile_public &&
        row.qq_group_notify_enabled &&
        !isReviewOnlyHandle(ctx, row.author_handle),
      );
      if (canRemindOneBotInGroup && onebotConfig && boundQq) {
        const onebotGroups = await resolveOneBotGroups(ctx, 'submission');
        if (onebotGroups.length > 0) {
          const segments = buildChangesRequestedOneBotSegments({
            title: row.title,
            contributionsUrl: detailUrl,
            mentionQq: boundQq,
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
      }

      const allowQqOfficialGroupReminder =
        row.credit_mode === 'public' &&
        row.author_status === 'active' &&
        row.is_profile_public &&
        row.qq_group_notify_enabled &&
        !isReviewOnlyHandle(ctx, row.author_handle);

      if (allowQqOfficialGroupReminder) {
        const [qqOfficialGroups, authorQqBindingsByClient] = await Promise.all([
          resolveQqOfficialGroups(ctx, 'submission'),
          resolveUserQqOfficialBindingsByClient(ctx, row.author_id),
        ]);
        if (qqOfficialGroups.length > 0 && authorQqBindingsByClient.size > 0) {
          const qqOutcome = await deliverToQqOfficialGroups(
            ctx,
            dedupeKey,
            qqOfficialGroups,
            (target) => {
              const binding = authorQqBindingsByClient.get(target.clientId);
              if (!binding?.hasAnyBinding) return null;
              return buildQqOfficialChangesRequestedPayload({
                title: row.title,
                authorName: row.author_display_name,
                memberOpenId: binding.memberOpenId,
                contributionsUrl: detailUrl,
              });
            },
            'submission_notify_enabled',
          );
          retryableFailures += qqOutcome.retryableFailures;
        }
      }
    }

    const emailOutcome = await deliverAuthorSubmissionStatusEmail(ctx, dedupeKey, {
      submissionId,
      revisionNo,
      action,
      title: row.title,
      type: row.type,
      points,
      pageUrl,
      contributionsUrl,
      detailUrl,
      editUrl,
      authorId: row.author_id,
      authorDisplayName: row.author_display_name,
      authorStatus: row.author_status,
    });
    if (emailOutcome.retryableFailure) retryableFailures += 1;

    if (retryableFailures > 0) {
      throw new Error('changes_requested_delivery_retryable');
    }
    return;
  }

  // 3. Approved (`approve`): Public celebration to enabled groups; respect anonymity, profile privacy, and QQ @ toggle!
  if (action === 'approve') {
    if (row.status !== 'approved' || row.revoked_or_hidden) return;

    const allowPublicCredit =
      row.credit_mode === 'public' &&
      row.author_status === 'active' &&
      row.is_profile_public &&
      row.qq_group_notify_enabled &&
      !isReviewOnlyHandle(ctx, row.author_handle);

    const mentionQq = allowPublicCredit ? boundQq : null;
    let retryableFailures = 0;
    let sentMentionToGroup = false;

    if (qqEnabled) {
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
        const authorQqBindingsByClient = allowPublicCredit
          ? await resolveUserQqOfficialBindingsByClient(ctx, row.author_id)
          : new Map<string, QqOfficialAuthorGroupBinding>();
        let mentionedOfficialAuthor = false;
        const qqOutcome = await deliverToQqOfficialGroups(
          ctx,
          dedupeKey,
          qqOfficialGroups,
          (target) => {
            const memberOpenId = allowPublicCredit
              ? (authorQqBindingsByClient.get(target.clientId)?.memberOpenId ?? null)
              : null;
            if (memberOpenId) mentionedOfficialAuthor = true;
            return buildQqOfficialApprovedPayload({
              title: row.title,
              type: row.type,
              points,
              pageUrl,
              authorName: allowPublicCredit ? row.author_display_name : null,
              memberOpenId,
            });
          },
          'submission_notify_enabled',
        );
        retryableFailures += qqOutcome.retryableFailures;
        if (qqOutcome.sent > 0 && mentionedOfficialAuthor) {
          sentMentionToGroup = true;
        }
      }

      if (sentMentionToGroup) {
        await ctx.db.query(
          `UPDATE notifications
           SET bot_delivered_at = now()
           WHERE dedupe_key = $1 AND bot_delivered_at IS NULL`,
          [`submission.approved:${submissionId}`],
        );
      }
    }

    const emailOutcome = await deliverAuthorSubmissionStatusEmail(ctx, dedupeKey, {
      submissionId,
      revisionNo,
      action,
      title: row.title,
      type: row.type,
      points,
      pageUrl,
      contributionsUrl,
      authorId: row.author_id,
      authorDisplayName: row.author_display_name,
      authorStatus: row.author_status,
    });
    if (emailOutcome.retryableFailure) retryableFailures += 1;

    if (retryableFailures > 0) {
      throw new Error('approved_group_delivery_retryable');
    }
  }
}

/**
 * Outbox handler for `bot.review_alert`.
 * Sends concise pending-review notifications to configured maintainer review groups,
 * maintainer QQ private channels (QQ Official C2C `user_openid` + OneBot `qq_number`),
 * and maintainer email fallback (`admin@scswiki.com`) on initial submission (`revisionNo = 1`)
 * and resubmission (`revisionNo >= 2`).
 * Never reads or transmits submission body, notes, or attachment contents.
 */
export async function runMaintainerReviewAlert(
  ctx: Context,
  submissionId: string,
  revisionNo: number,
): Promise<void> {
  if (!submissionId || !Number.isInteger(revisionNo) || revisionNo < 1) return;

  const [row] = await ctx.db.query<{
    id: string;
    type: SubmissionType;
    status: string;
    credit_mode: 'public' | 'anonymous';
    revision_no: number;
    title: string;
    attachment_count: number;
    author_id: string;
    author_display_name: string;
  }>(
    `SELECT s.id,
            s.type,
            s.status,
            s.credit_mode,
            r.revision_no,
            r.title,
            cardinality(r.attachment_ids)::int AS attachment_count,
            u.id AS author_id,
            u.display_name AS author_display_name
     FROM submission_revisions r
     JOIN submissions s ON s.id = r.submission_id
     JOIN users u ON u.id = scs_effective_user(s.author_user_id)
     WHERE r.submission_id = $1 AND r.revision_no = $2`,
    [submissionId, revisionNo],
  );
  if (!row) return;
  if (row.status === 'withdrawn') return;

  const onebotConfig = getOneBotConfig(ctx);
  const [onebotGroups, qqOfficialGroups, maintainerIds] = await Promise.all([
    resolveOneBotGroups(ctx, 'review'),
    resolveQqOfficialGroups(ctx, 'review'),
    resolveActiveMaintainerIds(ctx, row.author_id),
  ]);

  const dedupeKey = `review:${submissionId}:${revisionNo}`;
  const reviewUrl = buildReviewItemUrl(ctx.env.siteOrigin, row.id);
  const isAnonymous = row.credit_mode === 'anonymous';
  let retryableFailures = 0;

  const onebotAlertSegments = buildMaintainerReviewAlertOneBotSegments({
    submissionId: row.id,
    revisionNo: row.revision_no,
    title: row.title,
    type: row.type,
    authorDisplayName: row.author_display_name,
    isAnonymous,
    attachmentCount: row.attachment_count,
    reviewUrl,
  });

  // 1. OneBot review groups
  if (onebotConfig && onebotGroups.length > 0) {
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
      const outcome = await sendOneBotGroupMsg(onebotConfig, groupId, onebotAlertSegments);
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

  // 2. QQ Official review groups
  if (qqOfficialGroups.length > 0) {
    const qqGroupPayload = buildQqOfficialReviewAlertPayload({
      submissionId: row.id,
      revisionNo: row.revision_no,
      title: row.title,
      type: row.type,
      authorDisplayName: row.author_display_name,
      isAnonymous,
      attachmentCount: row.attachment_count,
      reviewUrl,
      isC2C: false,
    });
    const qqOutcome = await deliverToQqOfficialGroups(
      ctx,
      dedupeKey,
      qqOfficialGroups,
      qqGroupPayload,
      'review_notify_enabled',
    );
    retryableFailures += qqOutcome.retryableFailures;
  }

  // 3. Per-maintainer private notifications (QQ Official C2C DM, OneBot DM, Email fallback)
  if (maintainerIds.length > 0) {
    const qqC2cPayload = buildQqOfficialReviewAlertPayload({
      submissionId: row.id,
      revisionNo: row.revision_no,
      title: row.title,
      type: row.type,
      authorDisplayName: row.author_display_name,
      isAnonymous,
      attachmentCount: row.attachment_count,
      reviewUrl,
      isC2C: true,
    });
    const emailReady = canSendReviewEmails(ctx.env);
    const seenMaintainerEmails = new Set<string>();

    for (const maintainerId of maintainerIds) {
      // 3a. QQ Official C2C DM (`user_openid`)
      const c2cTarget = await resolveUserQqOfficialC2cTarget(ctx, maintainerId);
      if (c2cTarget) {
        const c2cOutcome = await deliverToQqOfficialC2cTarget(
          ctx,
          dedupeKey,
          c2cTarget,
          qqC2cPayload,
        );
        if (c2cOutcome.retryableFailure) retryableFailures += 1;
      }

      // 3b. OneBot private DM (`qq_number`), quietly skips on non-friend/failure
      if (onebotConfig) {
        const maintainerQq = await resolveUserBoundOneBotQq(ctx, maintainerId);
        if (maintainerQq) {
          const targetKey = `onebot:dm:${maintainerId}`;
          const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
          if (claimState === 'in_flight') {
            retryableFailures += 1;
          } else if (claimState === 'claimed') {
            const outcome = await sendOneBotPrivateMsg(
              onebotConfig,
              maintainerQq,
              onebotAlertSegments,
            );
            if (outcome.ok) {
              await markTargetSent(ctx.db, dedupeKey, targetKey);
            } else {
              await markTargetSkipped(ctx.db, dedupeKey, targetKey, outcome.reason);
            }
          }
        }
      }

      // 3c. Maintainer pending-review email fallback (deduplicated by normalized email address)
      if (emailReady) {
        const maintainerEmail = await resolveUserDeliverableEmail(ctx.db, maintainerId);
        if (maintainerEmail && !seenMaintainerEmails.has(maintainerEmail)) {
          seenMaintainerEmails.add(maintainerEmail);
          const legacyTargetKey = `email:reviewer:${maintainerId}`;
          const [legacySettled] = await ctx.db.query<{ status: string }>(
            `SELECT status FROM bot_submission_deliveries
             WHERE dedupe_key = $1 AND target_key = $2 AND status IN ('sent', 'skipped')`,
            [dedupeKey, legacyTargetKey],
          );
          if (!legacySettled) {
            const addrHash = createHash('sha256')
              .update(maintainerEmail)
              .digest('hex')
              .slice(0, 32);
            const targetKey = `email:reviewer_addr:${addrHash}`;
            const claimState = await claimDeliveryTarget(ctx.db, dedupeKey, targetKey);
            if (claimState === 'in_flight') {
              retryableFailures += 1;
            } else if (claimState === 'claimed') {
              const mail = buildMaintainerReviewAlertEmail({
                to: maintainerEmail,
                ticketCode: formatSubmissionTicketCode(row.id),
                submissionId: row.id,
                revisionNo: row.revision_no,
                title: row.title,
                type: row.type,
                authorDisplayName: row.author_display_name,
                isAnonymous,
                attachmentCount: row.attachment_count,
                reviewUrl,
                siteOrigin: ctx.env.siteOrigin,
                messageId: buildDeterministicEmailMessageId(
                  dedupeKey,
                  targetKey,
                  ctx.env.siteOrigin,
                ),
              });
              try {
                await sendMail(ctx.env, mail);
                await markTargetSent(ctx.db, dedupeKey, targetKey);
              } catch {
                await markTargetFailed(ctx.db, dedupeKey, targetKey, 'smtp_send_failed');
                retryableFailures += 1;
              }
            }
          }
        }
      }
    }
  }

  if (retryableFailures > 0) {
    throw new Error('review_alert_delivery_retryable');
  }
}
