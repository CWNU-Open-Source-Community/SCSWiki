import type { SubmissionType } from '@scswiki/shared';
import type { Env } from '../env';
import type { Mail } from '../lib/mailer';
import { escapeHtml } from '../modules/auth/otp-email';
import { isReservedPlaceholderEmailDomain } from './ai-prereview-static';

export type ReviewStatusEmailAction = 'approve' | 'request_changes' | 'reject';

const DEFAULT_SITE_ORIGIN = 'https://scswiki.com';
const SANS_FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO_FONT_STACK =
  "'SFMono-Regular', ui-monospace, Menlo, Consolas, 'Liberation Mono', monospace";

const SUBMISSION_TYPE_LABELS: Record<SubmissionType, string> = {
  course_material: '补充课程资料',
  page_revision: '修订现有词条',
  quick_fix: '快速纠错',
  event_entry: '竞赛与活动',
  faq_guide: '补充问答/指南',
};

const BASIC_EMAIL_RE = /^[^\s@<>()[\]\\,;:"']+@([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

export function canSendReviewEmails(
  env: Pick<Env, 'reviewEmailNotifyEnabled' | 'smtpUrl' | 'mailFrom'>,
): boolean {
  return Boolean(env.reviewEmailNotifyEnabled && env.smtpUrl && env.mailFrom);
}

export function isDeliverableRealEmail(rawEmail: string | null | undefined): rawEmail is string {
  if (typeof rawEmail !== 'string') return false;
  const trimmed = rawEmail.normalize('NFKC').trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || /[\r\n\s\p{Cc}]/u.test(trimmed)) {
    return false;
  }
  if (!BASIC_EMAIL_RE.test(trimmed)) {
    return false;
  }
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return false;
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (!local || !domain) return false;

  if (
    isReservedPlaceholderEmailDomain(domain) ||
    domain.endsWith('.local') ||
    domain.endsWith('.lan') ||
    domain.endsWith('.internal') ||
    /(?:^|\.)no-?reply(?:\.|$)/i.test(domain)
  ) {
    return false;
  }

  if (
    /(?:^|[+._-])(?:no-?reply|do-?not-?reply)(?:$|[+._-])/i.test(local) ||
    /^noreply/i.test(local)
  ) {
    return false;
  }

  return true;
}

export function maskEmailForPreview(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.indexOf('@');
  if (at <= 0) return '***';
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  const prefix = local.length <= 2 ? (local[0] ?? '*') : local.slice(0, 2);
  return `${prefix}***@${domain}`;
}

export function sanitizeEmailInlineText(value: string, maxChars = 80): string {
  const cleaned = value
    .replace(/[\r\n\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Mask any accidental 10-18 digit numbers (e.g. phone or student ID) in untrusted titles
  const masked = cleaned.replace(/(?<!\d)\d{10,18}(?!\d)/g, (digits) => {
    return `${digits.slice(0, 3)}****${digits.slice(-2)}`;
  });
  const chars = [...masked];
  if (chars.length <= maxChars) return masked;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function sanitizeEmailMultilineNote(value: string | null | undefined, maxChars = 1200): string {
  if (!value) return '';
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  const chars = [...normalized];
  if (chars.length <= maxChars) return normalized;
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

function normalizeSiteOrigin(siteOrigin?: string): string {
  const trimmed = siteOrigin?.trim();
  if (!trimmed) return DEFAULT_SITE_ORIGIN;
  try {
    return new URL('/', trimmed).origin;
  } catch {
    return DEFAULT_SITE_ORIGIN;
  }
}

function renderEmailShell(input: {
  siteOrigin: string;
  subject: string;
  preheader: string;
  accentColor: string;
  badgeText: string;
  badgeBg: string;
  badgeBorder: string;
  badgeColor: string;
  heading: string;
  intro: string;
  metaRows: Array<{ label: string; valueHtml: string }>;
  noteTitle?: string;
  noteText?: string;
  ctaLabel: string;
  ctaUrl: string;
  secondaryLink?: { prefix: string; label: string; url: string };
  secondaryNote?: string;
}): string {
  const escapedSubject = escapeHtml(input.subject);
  const escapedPreheader = escapeHtml(input.preheader);
  const escapedLogoUrl = escapeHtml(`${input.siteOrigin}/logo-email.png`);
  const escapedBadge = escapeHtml(input.badgeText);
  const escapedHeading = escapeHtml(input.heading);
  const escapedIntro = escapeHtml(input.intro);
  const escapedCtaLabel = escapeHtml(input.ctaLabel);
  const escapedCtaUrl = escapeHtml(input.ctaUrl);
  const preheaderPadding = '&#847; &zwnj; &nbsp; '.repeat(14);

  const metaTableHtml = input.metaRows
    .map(
      (row) => `
      <tr>
        <td valign="top" style="padding:7px 12px 7px 0;font-family:${SANS_FONT_STACK};font-size:13px;line-height:1.55;color:#686870;white-space:nowrap;width:84px;">${escapeHtml(row.label)}</td>
        <td valign="top" style="padding:7px 0;font-family:${SANS_FONT_STACK};font-size:13.5px;line-height:1.55;color:#19191D;font-weight:500;word-break:break-word;">${row.valueHtml}</td>
      </tr>`,
    )
    .join('');

  const noteBlockHtml =
    input.noteText && input.noteTitle
      ? `
      <div style="margin:0 0 22px 0;padding:14px 16px;background-color:#F8FAFC;border:1px solid #E2E8F0;border-left:3px solid ${input.accentColor};border-radius:6px;">
        <div style="margin:0 0 6px 0;font-family:${SANS_FONT_STACK};font-size:12.5px;line-height:1.4;font-weight:600;color:#475569;">${escapeHtml(input.noteTitle)}</div>
        <div style="margin:0;font-family:${SANS_FONT_STACK};font-size:13.5px;line-height:1.65;color:#1E293B;word-break:break-word;">${input.noteText
          .split('\n')
          .map((line) => escapeHtml(line))
          .join('<br />')}</div>
      </div>`
      : '';

  const secondaryLinkHtml = input.secondaryLink
    ? `<p style="margin:8px 0 0 0;font-family:${SANS_FONT_STACK};font-size:12.5px;line-height:1.55;color:#525259;word-break:break-all;">${escapeHtml(input.secondaryLink.prefix)}<a href="${escapeHtml(input.secondaryLink.url)}" style="color:#0066C6;text-decoration:underline;">${escapeHtml(input.secondaryLink.label)}</a></p>`
    : '';

  const secondaryHtml = input.secondaryNote
    ? `<p style="margin:16px 0 0 0;font-family:${SANS_FONT_STACK};font-size:12.5px;line-height:1.6;color:#686870;">${escapeHtml(input.secondaryNote)}</p>`
    : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <title>${escapedSubject}</title>
</head>
<body style="margin:0;padding:0;width:100%;background-color:#F5F6FA;color:#19191D;font-family:${SANS_FONT_STACK};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;mso-hide:all;">${escapedPreheader}${preheaderPadding}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:#F5F6FA;margin:0;padding:0;">
    <tr>
      <td align="center" style="padding:32px 16px;background-color:#F5F6FA;">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;margin:0 auto;border-collapse:separate;border-spacing:0;">
          <tr>
            <td style="padding:0;">
              <div style="background-color:#FFFFFF;border:1px solid #E3E3E8;border-radius:10px;overflow:hidden;">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:#FFFFFF;">
                  <tr>
                    <td height="3" style="height:3px;line-height:3px;font-size:0;background-color:${input.accentColor};">&nbsp;</td>
                  </tr>
                  <tr>
                    <td style="padding:20px 28px;border-bottom:1px solid #EBEBEF;background-color:#FFFFFF;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
                        <tr>
                          <td align="left" valign="middle">
                            <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                              <tr>
                                <td valign="middle" style="padding-right:10px;">
                                  <img src="${escapedLogoUrl}" width="26" height="26" alt="" style="display:block;width:26px;height:26px;border:0;" />
                                </td>
                                <td valign="middle" style="font-family:${SANS_FONT_STACK};font-size:18px;line-height:1.2;font-weight:700;color:#161619;">SCSWiki</td>
                              </tr>
                            </table>
                          </td>
                          <td align="right" valign="middle" style="padding-left:12px;">
                            <span style="display:inline-block;background-color:${input.badgeBg};border:1px solid ${input.badgeBorder};border-radius:4px;padding:3px 10px;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.4;font-weight:600;color:${input.badgeColor};white-space:nowrap;">${escapedBadge}</span>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:24px 28px;background-color:#FFFFFF;text-align:left;">
                      <h1 style="margin:0 0 10px 0;font-family:${SANS_FONT_STACK};font-size:17px;line-height:1.45;font-weight:700;color:#19191D;">${escapedHeading}</h1>
                      <p style="margin:0 0 18px 0;font-family:${SANS_FONT_STACK};font-size:14px;line-height:1.65;color:#525259;">${escapedIntro}</p>
                      <div style="margin:0 0 20px 0;padding:12px 16px;background-color:#F8F9FC;border:1px solid #E5E7EB;border-radius:8px;">
                        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
                          ${metaTableHtml}
                        </table>
                      </div>
                      ${noteBlockHtml}
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;">
                        <tr>
                          <td align="center" style="border-radius:6px;background-color:${input.accentColor};">
                            <a href="${escapedCtaUrl}" style="display:inline-block;padding:10px 20px;font-family:${SANS_FONT_STACK};font-size:14px;line-height:1.4;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:6px;">${escapedCtaLabel}</a>
                          </td>
                        </tr>
                      </table>
                      <p style="margin:12px 0 0 0;font-family:${MONO_FONT_STACK};font-size:12px;line-height:1.5;color:#686870;word-break:break-all;">直达链接：<a href="${escapedCtaUrl}" style="color:#0066C6;text-decoration:underline;">${escapedCtaUrl}</a></p>
                      ${secondaryLinkHtml}
                      ${secondaryHtml}
                    </td>
                  </tr>
                  <tr>
                    <td style="background-color:#F8F8FA;border-top:1px solid #EBEBEF;padding:14px 28px;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.5;color:#686870;">
                      西华师范大学计算机学院学生知识库（非官方） · <a href="${escapeHtml(input.siteOrigin)}" style="color:#525259;text-decoration:none;">scswiki.com</a> · 系统自动通知
                    </td>
                  </tr>
                </table>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildMaintainerReviewAlertEmail(input: {
  to: string;
  ticketCode: string;
  submissionId: string;
  revisionNo: number;
  title: string;
  type: SubmissionType;
  authorDisplayName: string;
  isAnonymous: boolean;
  attachmentCount: number;
  reviewUrl: string;
  siteOrigin?: string;
  messageId?: string;
}): Mail & { html: string } {
  const origin = normalizeSiteOrigin(input.siteOrigin);
  const rev = Math.max(1, Math.trunc(input.revisionNo));
  const isResubmit = rev >= 2;
  const stageLabel = isResubmit ? `退回重交（第 ${rev} 版）` : '首次提交（第 1 版）';
  const safeTitle = sanitizeEmailInlineText(input.title, 80) || '未命名投稿';
  const safeAuthor = sanitizeEmailInlineText(input.authorDisplayName, 40) || '同学';
  const authorLine = input.isAnonymous ? `${safeAuthor}（匿名署名）` : safeAuthor;
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const attCount = Math.max(0, Math.trunc(input.attachmentCount));
  const attLine = attCount > 0 ? `${attCount} 个附件` : '无附件';

  const subject = `[SCSWiki 待审] ${input.ticketCode} ${isResubmit ? `退回重交第 ${rev} 版` : '新投稿'}：《${safeTitle}》`;

  const text = [
    `【SCSWiki · 内容审核待办提醒】`,
    isResubmit
      ? `工单 ${input.ticketCode} 已由投稿同学修改后重新提交（第 ${rev} 版），请前往审核台审阅：`
      : `收到新的学生共建投稿（${input.ticketCode}），请前往内容审核台认领审阅：`,
    '',
    `• 工单编号：${input.ticketCode}`,
    `• 投稿标题：《${safeTitle}》`,
    `• 投稿类型：${typeLabel}`,
    `• 提交阶段：${stageLabel}`,
    `• 投稿同学：${authorLine}`,
    `• 附件数量：${attLine}`,
    `• 审核台直达：${input.reviewUrl}`,
    '',
    '（为保护隐私安全，提醒邮件不包含投稿正文与附件内容，请登录审核台核验详情。）',
    '西华师范大学计算机学院学生知识库（非官方） · https://scswiki.com · 系统自动发送',
  ].join('\n');

  const html = renderEmailShell({
    siteOrigin: origin,
    subject,
    preheader: `${input.ticketCode} ${stageLabel}《${safeTitle}》等待审核`,
    accentColor: '#0066C6',
    badgeText: isResubmit ? `退回重交 · 第 ${rev} 版` : '新投稿待审',
    badgeBg: '#EEF4FF',
    badgeBorder: '#C7D7FE',
    badgeColor: '#1E40AF',
    heading: isResubmit ? '退回修改的投稿已重新提交待审' : '收到新的知识库投稿待审',
    intro: '请登录 SCSWiki 内容审核台认领并核验以下工单（邮件仅展示脱敏元数据，不含投稿正文）：',
    metaRows: [
      {
        label: '工单编号',
        valueHtml: `<span style="font-family:${MONO_FONT_STACK};font-weight:700;">${escapeHtml(input.ticketCode)}</span>`,
      },
      { label: '投稿标题', valueHtml: `《${escapeHtml(safeTitle)}》` },
      { label: '投稿类型', valueHtml: escapeHtml(typeLabel) },
      { label: '提交阶段', valueHtml: escapeHtml(stageLabel) },
      { label: '投稿同学', valueHtml: escapeHtml(authorLine) },
      { label: '附件数量', valueHtml: escapeHtml(attLine) },
    ],
    ctaLabel: '前往审核台审阅工单',
    ctaUrl: input.reviewUrl,
    secondaryNote: '安全提示：为保护投稿隐私，邮件内不附带投稿正文或附件文件。',
  });

  return {
    to: input.to,
    subject,
    text,
    html,
    ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
  };
}

export function buildAuthorSubmissionStatusEmail(input: {
  to: string;
  action: ReviewStatusEmailAction;
  ticketCode: string;
  revisionNo: number;
  title: string;
  type: SubmissionType;
  authorDisplayName: string;
  points?: number | null;
  pageUrl?: string;
  contributionsUrl: string;
  detailUrl?: string;
  editUrl?: string;
  noteToAuthor?: string | null;
  siteOrigin?: string;
  messageId?: string;
}): Mail & { html: string } {
  const origin = normalizeSiteOrigin(input.siteOrigin);
  const safeTitle = sanitizeEmailInlineText(input.title, 80) || '未命名投稿';
  const safeAuthor = sanitizeEmailInlineText(input.authorDisplayName, 40) || '同学';
  const typeLabel = SUBMISSION_TYPE_LABELS[input.type] ?? input.type;
  const rev = Math.max(1, Math.trunc(input.revisionNo));
  const cleanNote = sanitizeEmailMultilineNote(input.noteToAuthor);

  if (input.action === 'approve') {
    const points = Math.max(0, Math.trunc(input.points ?? 0));
    const pageUrl = input.pageUrl || `${origin}/`;
    const subject = `[SCSWiki 审核通过] 恭喜！你的投稿《${safeTitle}》已收录上线`;
    const textLines = [
      `【SCSWiki · 投稿审核通过通知】`,
      `${safeAuthor} 同学，你好！`,
      '',
      `感谢参与知识库共建，你提交的《${safeTitle}》已通过审核并收录上线：`,
      `• 工单编号：${input.ticketCode}`,
      `• 投稿类型：${typeLabel}`,
      `• 贡献奖励：+${points} 贡献值`,
      `• 上线页面：${pageUrl}`,
      `• 我的贡献：${input.contributionsUrl}`,
      ...(cleanNote ? ['', '审核员附言：', cleanNote] : []),
      '',
      '西华师范大学计算机学院学生知识库（非官方） · https://scswiki.com · 系统自动发送',
    ];
    const html = renderEmailShell({
      siteOrigin: origin,
      subject,
      preheader: `恭喜！《${safeTitle}》已通过审核，获得 +${points} 贡献值`,
      accentColor: '#059669',
      badgeText: '审核通过',
      badgeBg: '#ECFDF5',
      badgeBorder: '#A7F3D0',
      badgeColor: '#065F46',
      heading: `恭喜 ${safeAuthor} 同学，你的投稿已通过审核！`,
      intro: '感谢你为西华师大计算机学院同学贡献可靠经验与资料，本次审核结果如下：',
      metaRows: [
        {
          label: '工单编号',
          valueHtml: `<span style="font-family:${MONO_FONT_STACK};">${escapeHtml(input.ticketCode)}</span>`,
        },
        { label: '投稿标题', valueHtml: `《${escapeHtml(safeTitle)}》` },
        { label: '投稿类型', valueHtml: escapeHtml(typeLabel) },
        {
          label: '获得奖励',
          valueHtml: `<strong style="color:#059669;">+${escapeHtml(String(points))} 贡献值</strong>`,
        },
        {
          label: '我的贡献',
          valueHtml: `<a href="${escapeHtml(input.contributionsUrl)}" style="color:#0066C6;text-decoration:underline;">查看个人贡献记录</a>`,
        },
      ],
      ...(cleanNote ? { noteTitle: '审核员附言', noteText: cleanNote } : {}),
      ctaLabel: '查看已上线页面',
      ctaUrl: pageUrl,
    });
    return {
      to: input.to,
      subject,
      text: textLines.join('\n'),
      html,
      ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
    };
  }

  if (input.action === 'request_changes') {
    const editTargetUrl = input.editUrl || input.detailUrl || input.contributionsUrl;
    const detailTargetUrl = input.detailUrl || input.contributionsUrl;
    const inPlaceReminder = `请直接在原工单上修改重交（如使用 CLI / MCP，请直接修订原工单编号 ${input.ticketCode}），无需新建投稿。`;
    const subject = `[SCSWiki 待修改] 你的投稿《${safeTitle}》有审核修改意见`;
    const textLines = [
      `【SCSWiki · 投稿退回修改通知】`,
      `${safeAuthor} 同学，你好：`,
      '',
      `你提交的《${safeTitle}》（${input.ticketCode}，第 ${rev} 版）收到了维护者审核修改意见，请根据意见完善后重新提交：`,
      `• 工单编号：${input.ticketCode}（第 ${rev} 版）`,
      `• 投稿类型：${typeLabel}`,
      ...(cleanNote ? ['', '审核修改意见：', cleanNote] : []),
      '',
      `直接打开原工单修改并重新提交：${editTargetUrl}`,
      ...(detailTargetUrl !== editTargetUrl ? [`查看工单详情与审核记录：${detailTargetUrl}`] : []),
      `重要提示：${inPlaceReminder}`,
      '',
      '西华师范大学计算机学院学生知识库（非官方） · https://scswiki.com · 系统自动发送',
    ];
    const html = renderEmailShell({
      siteOrigin: origin,
      subject,
      preheader: `《${safeTitle}》收到审核修改意见，请在原工单修改后重新提交`,
      accentColor: '#D97706',
      badgeText: '退回修改',
      badgeBg: '#FFFBEB',
      badgeBorder: '#FDE68A',
      badgeColor: '#92400E',
      heading: `${safeAuthor} 同学，你的投稿需要补充修改`,
      intro:
        '维护者已审阅你的投稿并留下了具体修订建议（该意见仅发往你的私密邮箱与站内通知，不会在公开群展示）：',
      metaRows: [
        {
          label: '工单编号',
          valueHtml: `<span style="font-family:${MONO_FONT_STACK};">${escapeHtml(input.ticketCode)}（第 ${escapeHtml(String(rev))} 版）</span>`,
        },
        { label: '投稿标题', valueHtml: `《${escapeHtml(safeTitle)}》` },
        { label: '投稿类型', valueHtml: escapeHtml(typeLabel) },
        { label: '当前状态', valueHtml: '待修改重交' },
      ],
      ...(cleanNote ? { noteTitle: '审核修改意见', noteText: cleanNote } : {}),
      ctaLabel: '直接修改原工单并重交',
      ctaUrl: editTargetUrl,
      ...(detailTargetUrl !== editTargetUrl
        ? {
            secondaryLink: {
              prefix: '或先查看工单详情与历史记录：',
              label: detailTargetUrl,
              url: detailTargetUrl,
            },
          }
        : {}),
      secondaryNote: `重要提示：${inPlaceReminder}`,
    });
    return {
      to: input.to,
      subject,
      text: textLines.join('\n'),
      html,
      ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
    };
  }

  const subject = `[SCSWiki 审核结果] 关于你的投稿《${safeTitle}》的审核状态通知`;
  const textLines = [
    `【SCSWiki · 投稿审核结果通知】`,
    `${safeAuthor} 同学，你好：`,
    '',
    `很遗憾，你提交的《${safeTitle}》（${input.ticketCode}）本次未能通过审核收录。`,
    `• 工单编号：${input.ticketCode}`,
    `• 投稿类型：${typeLabel}`,
    ...(cleanNote ? ['', '审核说明：', cleanNote] : []),
    '',
    `可登录站内「我的贡献」查看记录详情：${input.contributionsUrl}`,
    '',
    '感谢你对 SCSWiki 学生知识库的关注与支持！',
    '西华师范大学计算机学院学生知识库（非官方） · https://scswiki.com · 系统自动发送',
  ];
  const html = renderEmailShell({
    siteOrigin: origin,
    subject,
    preheader: `你提交的《${safeTitle}》未通过本次审核，可前往站内查看详情`,
    accentColor: '#475569',
    badgeText: '未通过审核',
    badgeBg: '#F1F5F9',
    badgeBorder: '#CBD5E1',
    badgeColor: '#334155',
    heading: `${safeAuthor} 同学，你的投稿审核已完成`,
    intro:
      '你提交的投稿本次未能通过审核收录（该通知仅发往你的个人私密邮箱与站内收件箱，绝不会发送到任何公开群）：',
    metaRows: [
      {
        label: '工单编号',
        valueHtml: `<span style="font-family:${MONO_FONT_STACK};">${escapeHtml(input.ticketCode)}</span>`,
      },
      { label: '投稿标题', valueHtml: `《${escapeHtml(safeTitle)}》` },
      { label: '投稿类型', valueHtml: escapeHtml(typeLabel) },
      { label: '当前状态', valueHtml: '未通过本次审核' },
    ],
    ...(cleanNote ? { noteTitle: '审核说明', noteText: cleanNote } : {}),
    ctaLabel: '前往站内「我的贡献」查看详情',
    ctaUrl: input.contributionsUrl,
  });
  return {
    to: input.to,
    subject,
    text: textLines.join('\n'),
    html,
    ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
  };
}
