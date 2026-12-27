import type { Mail } from '../../lib/mailer';

export type OtpEmailPurpose = 'login' | 'link_email' | 'step_up';

export type OtpEmailInput = {
  to: string;
  code: string;
  purpose: OtpEmailPurpose;
  expiresMinutes?: number;
  siteOrigin?: string;
};

const DEFAULT_SITE_ORIGIN = 'https://scswiki.com';
const SANS_FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO_FONT_STACK =
  "'SFMono-Regular', ui-monospace, Menlo, Consolas, 'Liberation Mono', monospace";

const PURPOSE_COPY: Record<
  OtpEmailPurpose,
  {
    badge: string;
    heading: string;
    intro: string;
  }
> = {
  login: {
    badge: '邮箱登录验证',
    heading: '你好，请验证你的邮箱',
    intro: '你正在登录或注册 SCSWiki 知识库账号，请在验证窗口输入以下 6 位数字验证码：',
  },
  link_email: {
    badge: '绑定邮箱验证',
    heading: '你好，请确认绑定此邮箱',
    intro: '你正在将此邮箱绑定至你的 SCSWiki 知识库账号，请在验证窗口输入以下 6 位数字验证码：',
  },
  step_up: {
    badge: '安全操作验证',
    heading: '你好，请完成安全二次验证',
    intro: '你正在进行 SCSWiki 账号敏感操作安全确认，请在验证窗口输入以下 6 位数字验证码：',
  },
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeSiteOrigin(siteOrigin?: string): string {
  const trimmed = siteOrigin?.trim();
  if (!trimmed) return DEFAULT_SITE_ORIGIN;
  const normalized = trimmed.replace(/\/+$/, '');
  return /^https?:\/\//i.test(normalized) ? normalized : DEFAULT_SITE_ORIGIN;
}

export function buildOtpEmail(input: OtpEmailInput): Mail & { html: string } {
  const copy = PURPOSE_COPY[input.purpose];
  const minutes = input.expiresMinutes ?? 10;
  const origin = normalizeSiteOrigin(input.siteOrigin);
  const subject = 'SCSWiki 邮箱验证码';

  const escapedSubject = escapeHtml(subject);
  const escapedCode = escapeHtml(String(input.code));
  const escapedMinutes = escapeHtml(String(minutes));
  const escapedBadge = escapeHtml(copy.badge);
  const escapedHeading = escapeHtml(copy.heading);
  const escapedIntro = escapeHtml(copy.intro);
  const escapedLogoUrl = escapeHtml(`${origin}/logo-email.png`);

  const preheaderPadding = '&#847; &zwnj; &nbsp; '.repeat(18);

  const text = [
    `【SCSWiki · ${copy.badge}】`,
    copy.heading,
    '',
    copy.intro,
    `你的 SCSWiki 验证码是 ${input.code}（${minutes} 分钟内单次有效，请勿将验证码透露给他人）。`,
    '',
    '如果不是你本人操作，请忽略本邮件，你的账号不会受到任何影响。',
    '',
    '西华师范大学计算机学院学生知识库（非官方） · https://scswiki.com · 系统自动发送',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no" />
  <title>${escapedSubject}</title>
  <style>
    :root { color-scheme: light; }
    @media only screen and (max-width: 520px) {
      .scs-canvas { padding: 20px 12px !important; }
      .scs-header { padding: 18px 20px !important; }
      .scs-body { padding: 24px 20px !important; }
      .scs-footer { padding: 14px 20px !important; }
      .scs-footer-cell { display: block !important; width: 100% !important; text-align: left !important; }
      .scs-footer-right { padding-top: 4px !important; }
      .scs-otp-code { font-size: 32px !important; letter-spacing: 8px !important; padding-left: 8px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;width:100%;background-color:#F5F6FA;color:#19191D;font-family:${SANS_FONT_STACK};-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <div style="display:none;font-size:1px;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;mso-hide:all;">验证码 ${escapedCode}（${escapedMinutes} 分钟内有效）— SCSWiki ${escapedBadge}，请勿将验证码透露给他人。${preheaderPadding}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:#F5F6FA;margin:0;padding:0;">
    <tr>
      <td align="center" class="scs-canvas" style="padding:36px 16px;background-color:#F5F6FA;">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;margin:0 auto;border-collapse:separate;border-spacing:0;">
          <tr>
            <td style="padding:0;">
              <div style="background-color:#FFFFFF;border:1px solid #E3E3E8;border-radius:12px;overflow:hidden;box-shadow:0 4px 16px rgba(15, 23, 42, 0.04);">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background-color:#FFFFFF;">
                  <tr>
                    <td height="3" style="height:3px;line-height:3px;font-size:0;mso-line-height-rule:exactly;background-color:#0066C6;">&nbsp;</td>
                  </tr>
                  <tr>
                    <td class="scs-header" style="padding:22px 32px;border-bottom:1px solid #EBEBEF;background-color:#FFFFFF;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
                        <tr>
                          <td align="left" valign="middle" style="vertical-align:middle;">
                            <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
                              <tr>
                                <td valign="middle" style="padding-right:10px;vertical-align:middle;">
                                  <img src="${escapedLogoUrl}" width="28" height="28" alt="" style="display:block;width:28px;height:28px;border:0;outline:none;text-decoration:none;" />
                                </td>
                                <td valign="middle" style="vertical-align:middle;font-family:${SANS_FONT_STACK};font-size:19px;line-height:1.2;font-weight:700;color:#161619;letter-spacing:-0.02em;">SCSWiki</td>
                              </tr>
                            </table>
                          </td>
                          <td align="right" valign="middle" style="vertical-align:middle;padding-left:12px;">
                            <span style="display:inline-block;background-color:#EEF4FF;border:1px solid #C7D7FE;border-radius:4px;padding:4px 10px;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.4;font-weight:600;color:#1E40AF;white-space:nowrap;">${escapedBadge}</span>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr>
                    <td class="scs-body" style="padding:28px 32px;background-color:#FFFFFF;text-align:left;">
                      <h1 style="margin:0 0 10px 0;font-family:${SANS_FONT_STACK};font-size:18px;line-height:1.4;font-weight:700;color:#19191D;">${escapedHeading}</h1>
                      <p style="margin:0 0 22px 0;font-family:${SANS_FONT_STACK};font-size:14px;line-height:1.65;color:#525259;text-wrap:pretty;">${escapedIntro}</p>
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:separate;border-spacing:0;margin:0 0 22px 0;">
                        <tr>
                          <td align="center" style="background-color:#EEF4FF;border:1px solid #C7D7FE;border-radius:8px;padding:22px 16px;text-align:center;">
                            <div class="scs-otp-code" style="display:block;font-family:${MONO_FONT_STACK};font-size:36px;line-height:1.2;font-weight:700;color:#0052A8;letter-spacing:10px;padding-left:10px;text-align:center;">${escapedCode}</div>
                            <p style="margin:10px 0 0 0;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.5;color:#525259;">${escapedMinutes} 分钟内单次有效 · 请勿将验证码透露给他人</p>
                          </td>
                        </tr>
                      </table>
                      <p style="margin:0;font-family:${SANS_FONT_STACK};font-size:13px;line-height:1.6;color:#686870;">如果这不是你本人的操作，请直接忽略此邮件，你的账号不会受到任何影响。</p>
                    </td>
                  </tr>
                  <tr>
                    <td class="scs-footer" style="background-color:#F8F8FA;border-top:1px solid #EBEBEF;padding:16px 32px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
                        <tr>
                          <td align="left" valign="middle" class="scs-footer-cell" style="vertical-align:middle;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.5;color:#686870;">西华师范大学计算机学院学生知识库（非官方）</td>
                          <td align="right" valign="middle" class="scs-footer-cell scs-footer-right" style="vertical-align:middle;font-family:${SANS_FONT_STACK};font-size:12px;line-height:1.5;color:#686870;white-space:nowrap;"><a href="https://scswiki.com" style="color:#525259;text-decoration:none;">scswiki.com</a> · 系统自动发送</td>
                        </tr>
                      </table>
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

  return {
    to: input.to,
    subject,
    text,
    html,
  };
}
