import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FastifyReply } from 'fastify';
import { Window } from 'happy-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendMailSpy, closeSpy, createTransportSpy } = vi.hoisted(() => {
  const send = vi.fn(async (_payload: Record<string, unknown>) => ({
    messageId: '<test@scswiki.com>',
  }));
  const close = vi.fn();
  const create = vi.fn(() => ({
    sendMail: send,
    close,
  }));
  return { sendMailSpy: send, closeSpy: close, createTransportSpy: create };
});

vi.mock('nodemailer', () => ({
  createTransport: createTransportSpy,
}));

import { readEnv } from '../../../src/env';
import { afterResponse, sendMail } from '../../../src/lib/mailer';
import {
  buildOtpEmail,
  escapeHtml,
  type OtpEmailPurpose,
} from '../../../src/modules/auth/otp-email';

function parseHtml(html: string) {
  const win = new Window();
  win.document.write(html);
  return win.document;
}

describe('SCSWiki branded OTP email template & mailer', () => {
  beforeEach(() => {
    sendMailSpy.mockClear();
    closeSpy.mockClear();
    createTransportSpy.mockClear();
  });

  it.each<{
    purpose: OtpEmailPurpose;
    badge: string;
    heading: string;
    intro: string;
  }>([
    {
      purpose: 'login',
      badge: '邮箱登录验证',
      heading: '你好，请验证你的邮箱',
      intro: '你正在登录或注册 SCSWiki 知识库账号，请在验证窗口输入以下 6 位数字验证码：',
    },
    {
      purpose: 'link_email',
      badge: '绑定邮箱验证',
      heading: '你好，请确认绑定此邮箱',
      intro: '你正在将此邮箱绑定至你的 SCSWiki 知识库账号，请在验证窗口输入以下 6 位数字验证码：',
    },
    {
      purpose: 'step_up',
      badge: '安全操作验证',
      heading: '你好，请完成安全二次验证',
      intro: '你正在进行 SCSWiki 账号敏感操作安全确认，请在验证窗口输入以下 6 位数字验证码：',
    },
  ])(
    'renders branded HTML and plain-text copy for purpose=$purpose',
    ({ purpose, badge, heading, intro }) => {
      const mail = buildOtpEmail({
        to: 'student@stu.cwnu.edu.cn',
        code: '761231',
        purpose,
        expiresMinutes: 10,
      });

      expect(mail.to).toBe('student@stu.cwnu.edu.cn');
      expect(mail.subject).toBe('SCSWiki 邮箱验证码');

      // Plain-text assertions & backward compatibility with existing OTP regexes
      expect(mail.text).toContain(badge);
      expect(mail.text).toContain(heading);
      expect(mail.text).toContain(intro);
      expect(mail.text.match(/验证码是 (\d{6})/)?.[1]).toBe('761231');
      expect(mail.text).toContain('10 分钟内单次有效');
      expect(mail.text).toContain('如果不是你本人操作，请忽略本邮件');
      expect(mail.text).toContain('西华师范大学计算机学院学生知识库（非官方）');

      // HTML assertions
      expect(mail.html).toContain('<!DOCTYPE html>');
      expect(mail.html).toContain('<meta name="color-scheme" content="light" />');
      expect(mail.html).toContain('role="presentation"');
      expect(mail.html).not.toMatch(/<svg\b/i);
      expect(mail.html).not.toMatch(/<script\b/i);
      expect(mail.html).toContain('https://scswiki.com/logo-email.png');
      expect(mail.html).toContain(badge);
      expect(mail.html).toContain(heading);
      expect(mail.html).toContain(intro);
      expect(mail.html).toContain('10 分钟内单次有效 · 请勿将验证码透露给他人');
      expect(mail.html).toContain(
        '如果这不是你本人的操作，请直接忽略此邮件，你的账号不会受到任何影响。',
      );
      expect(mail.html).toContain('西华师范大学计算机学院学生知识库（非官方）');
      expect(mail.html).toContain(
        '<a href="https://scswiki.com" style="color:#525259;text-decoration:none;">scswiki.com</a> · 系统自动发送',
      );

      const doc = parseHtml(mail.html);
      const firstBodyChild = doc.body.firstElementChild;
      expect(firstBodyChild?.textContent).toContain(
        `验证码 761231（10 分钟内有效）— SCSWiki ${badge}`,
      );

      const codeEl = doc.querySelector('.scs-otp-code');
      expect(codeEl).not.toBeNull();
      // Contiguous 6-digit text node with zero spaces for clean double-click copy
      expect(codeEl!.textContent).toBe('761231');
      expect(codeEl!.childNodes).toHaveLength(1);
      expect(codeEl!.getAttribute('style')).toContain('letter-spacing:10px');
      expect(codeEl!.getAttribute('style')).toContain('padding-left:10px');
    },
  );

  it('normalizes siteOrigin, supports custom expiry minutes, and escapes HTML special characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');

    const custom = buildOtpEmail({
      to: 'user@example.com',
      code: '<script>alert("1")</script>',
      purpose: 'login',
      expiresMinutes: 15,
      siteOrigin: 'https://mirror.scswiki.com///?a=1&b="2"',
    });

    expect(custom.html).not.toMatch(/<script\b/i);
    expect(custom.html).toContain('&lt;script&gt;alert(&quot;1&quot;)&lt;/script&gt;');
    expect(custom.html).toContain('15 分钟内单次有效');
    expect(custom.html).toContain(
      'src="https://mirror.scswiki.com///?a=1&amp;b=&quot;2&quot;/logo-email.png"'.replace(
        '///?',
        '///?',
      ),
    );

    const trailingTrimmed = buildOtpEmail({
      to: 'user@example.com',
      code: '049281',
      purpose: 'step_up',
      siteOrigin: 'https://staging.scswiki.com///',
    });
    expect(trailingTrimmed.html).toContain('src="https://staging.scswiki.com/logo-email.png"');

    const unsafeOrigin = buildOtpEmail({
      to: 'user@example.com',
      code: '049281',
      purpose: 'login',
      siteOrigin: 'javascript:alert(1)',
    });
    expect(unsafeOrigin.html).toContain('src="https://scswiki.com/logo-email.png"');
  });

  it('ships a crisp @2x transparent PNG logo asset under 3 KB in docs/public/logo-email.png', () => {
    const pngPath = resolve(process.cwd(), 'docs/public/logo-email.png');
    const buf = readFileSync(pngPath);
    expect(buf.byteLength).toBeGreaterThan(200);
    expect(buf.byteLength).toBeLessThan(3072);
    // PNG signature + IHDR width/height/colorType (56x56 RGBA = colorType 6)
    expect(buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(true);
    expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(buf.readUInt32BE(16)).toBe(56);
    expect(buf.readUInt32BE(20)).toBe(56);
    expect(buf[25]).toBe(6);
  });

  it('passes multipart html + text payloads through nodemailer sendMail and stays backward-compatible for plain-text mail', async () => {
    const env = readEnv({
      SCS_SMTP_URL: 'smtp://mailer.example.invalid:587',
      SCS_MAIL_FROM: 'SCSWiki <admin@scswiki.com>',
    });

    const otpMail = buildOtpEmail({
      to: 'student@stu.cwnu.edu.cn',
      code: '123456',
      purpose: 'login',
    });
    await sendMail(env, otpMail);

    expect(createTransportSpy).toHaveBeenCalledWith({
      url: 'smtp://mailer.example.invalid:587',
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    expect(sendMailSpy).toHaveBeenCalledTimes(1);
    expect(sendMailSpy).toHaveBeenCalledWith({
      from: 'SCSWiki <admin@scswiki.com>',
      to: 'student@stu.cwnu.edu.cn',
      subject: 'SCSWiki 邮箱验证码',
      text: otpMail.text,
      html: otpMail.html,
    });
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Plain-text-only notice omits html property, and messageId is forwarded when set
    await sendMail(env, {
      to: 'student@stu.cwnu.edu.cn',
      subject: 'SCSWiki 账号绑定提醒',
      text: '绑定提醒正文',
      messageId: '<scswiki-test-123@scswiki.com>',
    });
    expect(sendMailSpy).toHaveBeenLastCalledWith({
      from: 'SCSWiki <admin@scswiki.com>',
      to: 'student@stu.cwnu.edu.cn',
      subject: 'SCSWiki 账号绑定提醒',
      text: '绑定提醒正文',
      messageId: '<scswiki-test-123@scswiki.com>',
    });
    expect('html' in sendMailSpy.mock.calls[1]![0]).toBe(false);

    // Transport closes even when sendMail rejects
    sendMailSpy.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(sendMail(env, { to: 'x@example.com', subject: 's', text: 't' })).rejects.toThrow(
      'SMTP down',
    );
    expect(closeSpy).toHaveBeenCalledTimes(3);

    // afterResponse fires after raw response finish and swallows background SMTP failures
    const raw = new EventEmitter();
    const reply = { raw } as unknown as FastifyReply;
    afterResponse(reply, env, otpMail);
    expect(sendMailSpy).toHaveBeenCalledTimes(3);
    raw.emit('finish');
    await vi.waitFor(() => expect(sendMailSpy).toHaveBeenCalledTimes(4));
    expect(sendMailSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: 'student@stu.cwnu.edu.cn',
        html: otpMail.html,
        text: otpMail.text,
      }),
    );
  });
});
