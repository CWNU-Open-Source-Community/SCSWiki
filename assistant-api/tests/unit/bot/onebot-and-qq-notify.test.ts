import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  escapeCqCodeText,
  isValidQqNumericId,
  onebotAt,
  onebotText,
  sanitizeOneBotInlineText,
  sendOneBotGroupMsg,
  sendOneBotPrivateMsg,
} from '../../../src/integrations/onebot';
import {
  buildApprovedOneBotSegments,
  buildChangesRequestedOneBotSegments,
  buildContributionsUrl,
  buildMaintainerReviewAlertOneBotSegments,
  buildRejectedPrivateOneBotSegments,
  buildReviewItemUrl,
  buildSubmissionPageUrl,
  formatSubmissionTicketCode,
} from '../../../src/jobs/qq-notify';

describe('OneBot v11 security & structured segment builders', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('strictly validates numeric QQ user and group IDs and rejects @all / openid / CQ payloads', () => {
    expect(isValidQqNumericId('10001')).toBe(true);
    expect(isValidQqNumericId('2847593012')).toBe(true);
    expect(isValidQqNumericId('987654321012345')).toBe(true);

    for (const invalid of [
      '',
      'all',
      'ALL',
      '0',
      '012345',
      '-10001',
      '1234',
      '1234567890123456',
      ' 2847593012 ',
      'OPENID_8899AABB',
      '[CQ:at,qq=all]',
      '10001,qq=all',
      null,
      undefined,
      2847593012,
    ]) {
      expect(isValidQqNumericId(invalid), String(invalid)).toBe(false);
    }

    expect(onebotAt('2847593012')).toEqual({
      type: 'at',
      data: { qq: '2847593012' },
    });
    expect(() => onebotAt('all')).toThrow(/Invalid OneBot numeric QQ identifier/);
    expect(() => onebotAt('[CQ:at,qq=all]')).toThrow(/Invalid OneBot numeric QQ identifier/);
  });

  it('neutralizes CQ injection, control characters, newlines, and bidi overrides in untrusted text', () => {
    const malicious =
      '操作系统笔记\r\n[CQ:at,qq=all] \u202e[ cq : image,file=http://evil.invalid/x ] \u0007完';
    const sanitized = sanitizeOneBotInlineText(malicious, 80);

    expect(sanitized).not.toContain('\n');
    expect(sanitized).not.toContain('\r');
    expect(sanitized).not.toContain('\u202e');
    expect(sanitized).not.toContain('\u0007');
    expect(sanitized).not.toMatch(/\[\s*cq\s*:/i);
    expect(sanitized).toContain('［CQ:at,qq=all]');
    expect(sanitized).toContain('［ cq : image');

    const truncated = sanitizeOneBotInlineText('甲乙丙丁戊己庚辛壬癸', 5);
    expect([...truncated]).toHaveLength(5);
    expect(truncated).toBe('甲乙丙丁…');

    expect(escapeCqCodeText('a&b[CQ:at,qq=all]')).toBe('a&amp;b&#91;CQ:at&#44;qq=all&#93;');
  });

  it('formats approved, changes_requested, rejected, and maintainer review alert segments safely', () => {
    const pageUrl = buildSubmissionPageUrl('https://scswiki.com', '/materials/computer-os');
    expect(pageUrl).toBe('https://scswiki.com/materials/computer-os');
    expect(buildSubmissionPageUrl('https://scswiki.com', null)).toBe('https://scswiki.com/');

    // 1. Approved with public @mention
    const approvedMention = buildApprovedOneBotSegments({
      title: '操作系统期末复习提纲 [CQ:at,qq=all]',
      type: 'course_material',
      points: 40,
      pageUrl,
      mentionQq: '284759301',
    });
    expect(approvedMention).toHaveLength(2);
    expect(approvedMention[0]).toEqual({ type: 'at', data: { qq: '284759301' } });
    expect(approvedMention[1]?.type).toBe('text');
    const approvedText = (approvedMention[1] as { type: 'text'; data: { text: string } }).data.text;
    expect(approvedText).toContain('补充课程资料');
    expect(approvedText).toContain('+40 贡献值');
    expect(approvedText).toContain('https://scswiki.com/materials/computer-os');
    expect(approvedText).not.toContain('[CQ:');
    expect(approvedText).toContain('［CQ:at,qq=all]');

    // 2. Approved anonymous / opted-out (no @ segment, no QQ number)
    const approvedAnon = buildApprovedOneBotSegments({
      title: '新生校园网办理问答',
      type: 'faq_guide',
      points: 15,
      pageUrl: 'https://scswiki.com/start/faq',
      mentionQq: null,
    });
    expect(approvedAnon).toHaveLength(1);
    expect(approvedAnon[0]?.type).toBe('text');
    expect(JSON.stringify(approvedAnon)).not.toContain('"type":"at"');

    // 3. Changes requested: lightweight @author + link to /account/contributions, zero noteToAuthor
    const contributionsUrl = buildContributionsUrl('https://scswiki.com');
    expect(contributionsUrl).toBe('https://scswiki.com/account/contributions');
    const changesSegs = buildChangesRequestedOneBotSegments({
      title: '编译原理实验讲义',
      contributionsUrl,
      mentionQq: '284759301',
    });
    expect(changesSegs).toEqual([
      { type: 'at', data: { qq: '284759301' } },
      {
        type: 'text',
        data: {
          text: ' 你提交的《编译原理实验讲义》收到了审核修改意见，请前往 https://scswiki.com/account/contributions 查看并在原工单修改重交。',
        },
      },
    ]);

    // 4. Rejected private message: neutral guidance only, no @ segment
    const rejectedSegs = buildRejectedPrivateOneBotSegments({
      title: '测试草稿',
      contributionsUrl,
    });
    expect(rejectedSegs).toHaveLength(1);
    expect(rejectedSegs[0]?.type).toBe('text');
    expect(JSON.stringify(rejectedSegs)).toContain('https://scswiki.com/account/contributions');
    expect(JSON.stringify(rejectedSegs)).not.toContain('"type":"at"');

    // 5. Maintainer review alerts: clearly distinguish rev 1 vs rev >= 2
    const subId = '3f1c2b7a-5d0e-4f86-9a51-2f7f6f0d1e07';
    expect(formatSubmissionTicketCode(subId)).toBe('#SUB-0D1E07');
    const reviewUrl = buildReviewItemUrl('https://scswiki.com', subId);
    expect(reviewUrl).toBe(`https://scswiki.com/review/item?id=${subId}`);

    const rev1Alert = buildMaintainerReviewAlertOneBotSegments({
      submissionId: subId,
      revisionNo: 1,
      title: '数据结构课程笔记 [CQ:at,qq=all]',
      type: 'course_material',
      authorDisplayName: '林知行 [CQ:face,id=1]',
      isAnonymous: false,
      attachmentCount: 2,
      reviewUrl,
    });
    expect(rev1Alert).toHaveLength(1);
    const rev1Text = (rev1Alert[0] as { type: 'text'; data: { text: string } }).data.text;
    expect(rev1Text).toContain('📋 新投稿待审');
    expect(rev1Text).toContain('• 工单：#SUB-0D1E07');
    expect(rev1Text).toContain('• 类型：补充课程资料');
    expect(rev1Text).toContain('• 投稿人：林知行 ［CQ:face,id=1]');
    expect(rev1Text).toContain('• 附件：2 个');
    expect(rev1Text).toContain(`• 审核直达：https://scswiki.com/review/item?id=${subId}`);
    expect(rev1Text).not.toContain('[CQ:');

    const rev2Alert = buildMaintainerReviewAlertOneBotSegments({
      submissionId: subId,
      revisionNo: 2,
      title: '常见问题补充',
      type: 'faq_guide',
      authorDisplayName: '苏予安',
      isAnonymous: true,
      attachmentCount: 0,
      reviewUrl,
    });
    const rev2Text = (rev2Alert[0] as { type: 'text'; data: { text: string } }).data.text;
    expect(rev2Text).toContain('🔄 退回重交（第 2 版）待审');
    expect(rev2Text).toContain('• 投稿人：苏予安（匿名署名）');
    expect(rev2Text).not.toContain('• 附件：');
  });

  it('sends OneBot HTTP requests with bearer auth and classifies gateway rejections vs retryable 5xx/network errors', async () => {
    const calls: Array<{ url: string; auth?: string; body: unknown }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url: String(input),
        auth: headers.authorization,
        body: JSON.parse(String(init?.body ?? 'null')),
      });
      return Response.json({ status: 'ok', retcode: 0, data: { message_id: 99123 } });
    });

    const cfg = {
      baseUrl: 'http://127.0.0.1:3000/',
      accessToken: 'napcat-secret-token',
      timeoutMs: 3000,
    };

    // Guard validations before network
    expect(await sendOneBotGroupMsg(cfg, 'all', [onebotText('hi')])).toMatchObject({
      ok: false,
      retryable: false,
      reason: 'invalid_group_id',
    });
    expect(await sendOneBotGroupMsg(cfg, '765432100', [])).toMatchObject({
      ok: false,
      retryable: false,
      reason: 'empty_message',
    });
    expect(
      await sendOneBotPrivateMsg(cfg, '284759301', [{ type: 'at', data: { qq: '284759301' } }]),
    ).toMatchObject({
      ok: false,
      retryable: false,
      reason: 'at_not_allowed_in_private',
    });
    expect(calls).toHaveLength(0);

    // Valid group send
    const groupRes = await sendOneBotGroupMsg(cfg, '765432100', [
      onebotAt('284759301'),
      onebotText(' 你好'),
    ]);
    expect(groupRes).toEqual({ ok: true, retcode: 0, messageId: '99123' });
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:3000/send_group_msg',
      auth: 'Bearer napcat-secret-token',
      body: {
        group_id: 765432100,
        message: [
          { type: 'at', data: { qq: '284759301' } },
          { type: 'text', data: { text: ' 你好' } },
        ],
      },
    });

    // Non-friend private message failure (HTTP 200 with retcode 1200) -> non-retryable
    fetchSpy.mockResolvedValueOnce(
      Response.json({ status: 'failed', retcode: 1200, message: 'not friend' }),
    );
    const privRejected = await sendOneBotPrivateMsg(cfg, '284759301', [onebotText('状态通知')]);
    expect(privRejected).toEqual({
      ok: false,
      status: 200,
      retcode: 1200,
      retryable: false,
      reason: 'gateway_rejected_1200',
    });

    // HTTP 503 -> retryable
    fetchSpy.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));
    const group503 = await sendOneBotGroupMsg(cfg, '765432100', [onebotText('重试测试')]);
    expect(group503).toEqual({
      ok: false,
      status: 503,
      retryable: true,
      reason: 'http_503',
    });

    // Network rejection -> retryable
    fetchSpy.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const netFail = await sendOneBotGroupMsg(cfg, '765432100', [onebotText('断网测试')]);
    expect(netFail).toEqual({
      ok: false,
      status: 0,
      retryable: true,
      reason: 'network_error',
    });
  });
});
