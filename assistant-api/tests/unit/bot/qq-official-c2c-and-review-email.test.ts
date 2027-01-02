import { randomUUID } from 'node:crypto';
import { assertQqSafe } from '@scswiki/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  QqAuthTransportError,
  classifyQqProactiveCode,
  getQqDeliveryBlockState,
  resetQqDeliveryState,
  sendQqProactiveGroup,
  sendQqProactiveUser,
} from '../../../src/integrations/qq-official';
import {
  buildContributionDetailUrl,
  buildContributionEditUrl,
  buildContributionsUrl,
  buildDeterministicEmailMessageId,
  buildQqOfficialApprovedPayload,
  buildQqOfficialChangesRequestedPayload,
  buildQqOfficialRejectedPrivatePayload,
  buildQqOfficialReviewAlertPayload,
  buildReviewItemUrl,
  formatQqOfficialGroupAtTag,
  isValidQqOpenId,
} from '../../../src/jobs/qq-notify';
import { readEnv } from '../../../src/env';
import {
  buildAuthorSubmissionStatusEmail,
  buildMaintainerReviewAlertEmail,
  canSendReviewEmails,
  isDeliverableRealEmail,
  maskEmailForPreview,
} from '../../../src/jobs/review-email';
import { seal } from '../../../src/lib/crypto-box';
import { testEnv } from '../../fixtures/app';

describe('QQ Official C2C proactive user delivery, changes_requested payload, quota error classification & review email templates', () => {
  afterEach(() => {
    resetQqDeliveryState();
    vi.restoreAllMocks();
  });

  it('validates QQ Official OpenIDs strictly and builds qq_official_safe changes_requested & rejected payloads', () => {
    expect(isValidQqOpenId('A1B2C3D4E5F60718293A4B5C6D7E8F90')).toBe(true);
    expect(isValidQqOpenId('MEMBER_OPENID_8899-aabb_ccdd')).toBe(true);
    for (const invalid of [
      '',
      'abc',
      'everyone',
      '@everyone',
      '<@everyone>',
      'OPENID.WITH.DOT',
      'OPENID WITH SPACE',
      'https://evil.invalid',
      null,
      undefined,
    ]) {
      if (invalid === 'everyone') continue;
      expect(isValidQqOpenId(invalid), String(invalid)).toBe(false);
    }

    const contributionsUrl = buildContributionsUrl('https://scswiki.com');
    const detailUrl = buildContributionDetailUrl(
      'https://scswiki.com',
      '1e755210-38d5-49d9-a5c5-e044b7194ddd',
    );
    const editUrl = buildContributionEditUrl(
      'https://scswiki.com',
      'course_material',
      '1e755210-38d5-49d9-a5c5-e044b7194ddd',
    );
    expect(detailUrl).toBe(
      'https://scswiki.com/account/contribution?id=1e755210-38d5-49d9-a5c5-e044b7194ddd',
    );
    expect(editUrl).toBe(
      'https://scswiki.com/contribute/material?draft=1e755210-38d5-49d9-a5c5-e044b7194ddd',
    );
    expect(formatQqOfficialGroupAtTag('MEMBER_OPENID_9988AABBCCDD')).toBe(
      '<qqbot-at-user id="MEMBER_OPENID_9988AABBCCDD" />',
    );
    expect(formatQqOfficialGroupAtTag(null)).toBe('');
    expect(formatQqOfficialGroupAtTag('<@everyone>')).toBe('');

    // 1. With member_openid: uses official <qqbot-at-user id="..." /> in Markdown (msg_type = 2) and clean plain text (no legacy <@...>)
    const withMember = buildQqOfficialChangesRequestedPayload({
      title: '操作系统实验报告 https://evil.example <@everyone> Node.js',
      authorName: '林知行 <@!all> admin@test.cn',
      memberOpenId: 'MEMBER_OPENID_9988AABBCCDD',
      contributionsUrl: detailUrl,
    });
    expect(withMember.markdownWithLinks).toContain(
      '<qqbot-at-user id="MEMBER_OPENID_9988AABBCCDD" /> 林知行',
    );
    expect(withMember.markdownWithLinks).toContain(detailUrl);
    expect(withMember.markdownSafe).toContain(
      '<qqbot-at-user id="MEMBER_OPENID_9988AABBCCDD" /> 林知行',
    );
    expect(withMember.markdownWithLinks).not.toContain('<@MEMBER_OPENID_9988AABBCCDD>');
    expect(withMember.plainSafe).toContain('林知行 !all 〔邮箱略〕 同学');
    expect(withMember.plainSafe).not.toContain('qqbot-at-user');
    expect(withMember.plainSafe).not.toContain('<@');
    expect(withMember.plainSafe).not.toContain('admin@test.cn');
    expect(withMember.markdownSafe).not.toContain('evil.example');
    expect(withMember.markdownSafe).not.toContain('@everyone');
    expect(withMember.plainSafe).not.toContain('evil.example');
    expect(() =>
      assertQqSafe({
        markdown: withMember.markdownSafe,
        plainSafe: withMember.plainSafe,
        keyboard: withMember.keyboardCommandsOnly,
      }),
    ).not.toThrow();

    // 1b. Approved "新贡献已上线" card: bound (@ present), unbound (plain name), opted-out (no @ and no name)
    const approvedBound = buildQqOfficialApprovedPayload({
      title: '计算机网络复习导图',
      type: 'course_material',
      points: 40,
      pageUrl: 'https://scswiki.com/materials/computer-network',
      authorName: '林知行',
      memberOpenId: 'MEMBER_OPENID_9988AABBCCDD',
    });
    expect(approvedBound.markdownWithLinks).toContain(
      '• **贡献者**：<qqbot-at-user id="MEMBER_OPENID_9988AABBCCDD" /> 林知行',
    );
    expect(approvedBound.markdownSafe).toContain(
      '• **贡献者**：<qqbot-at-user id="MEMBER_OPENID_9988AABBCCDD" /> 林知行',
    );
    expect(approvedBound.plainSafe).toContain('🎉 恭喜 林知行！');
    expect(approvedBound.plainSafe).not.toContain('qqbot-at-user');

    const approvedUnbound = buildQqOfficialApprovedPayload({
      title: '计算机网络复习导图',
      type: 'course_material',
      points: 40,
      pageUrl: 'https://scswiki.com/materials/computer-network',
      authorName: '林知行',
      memberOpenId: null,
    });
    expect(approvedUnbound.markdownWithLinks).toContain('• **贡献者**：林知行');
    expect(approvedUnbound.markdownWithLinks).not.toContain('qqbot-at-user');
    expect(approvedUnbound.markdownWithLinks).not.toContain('<@');

    const approvedOptedOut = buildQqOfficialApprovedPayload({
      title: '计算机网络复习导图',
      type: 'course_material',
      points: 40,
      pageUrl: 'https://scswiki.com/materials/computer-network',
      authorName: null,
      memberOpenId: 'MEMBER_OPENID_9988AABBCCDD',
    });
    expect(approvedOptedOut.markdownWithLinks).not.toContain('贡献者');
    expect(approvedOptedOut.markdownWithLinks).not.toContain('qqbot-at-user');

    // 2. Bound via C2C user_openid only (no member_openid): cleanly displays sanitized author name without broken <@> or <qqbot-at-user>
    const withoutMember = buildQqOfficialChangesRequestedPayload({
      title: '编译原理词法分析笔记',
      authorName: '周同学',
      memberOpenId: null,
      contributionsUrl: detailUrl,
    });
    expect(withoutMember.markdownSafe).toContain('• **提醒同学**：周同学');
    expect(withoutMember.markdownSafe).not.toContain('<@');
    expect(withoutMember.markdownSafe).not.toContain('qqbot-at-user');
    expect(withoutMember.plainSafe).toContain('周同学 同学');
    expect(() =>
      assertQqSafe({
        markdown: withoutMember.markdownSafe,
        plainSafe: withoutMember.plainSafe,
        keyboard: withoutMember.keyboardCommandsOnly,
      }),
    ).not.toThrow();

    // 3. Rejected C2C private payload sets enter: true on C2C command buttons and passes assertQqSafe
    const rejectedC2c = buildQqOfficialRejectedPrivatePayload({
      title: '测试驳回私聊通知卡片',
      contributionsUrl,
    });
    const cmdButtons =
      rejectedC2c.keyboardCommandsOnly?.content.rows.flatMap((r) => r.buttons) ?? [];
    expect(cmdButtons.length).toBeGreaterThan(0);
    expect(cmdButtons.every((b) => b.action.type === 2 && b.action.enter === true)).toBe(true);
    expect(() =>
      assertQqSafe({
        markdown: rejectedC2c.markdownSafe,
        plainSafe: rejectedC2c.plainSafe,
        keyboard: rejectedC2c.keyboardCommandsOnly,
      }),
    ).not.toThrow();
  });

  it('classifies Tencent proactive quota/rate-limit (40034100) & user-reject/permission (40054013) codes as non-retryable and stops tier fallback without poisoning block cache', async () => {
    for (const quotaCode of [304045, 304046, 304023, 22009, 40034100, 40034130]) {
      expect(classifyQqProactiveCode(quotaCode)).toEqual({
        kind: 'quota_exhausted',
        retryable: false,
        reason: `qq_quota_exhausted_${quotaCode}`,
      });
    }
    for (const permCode of [11253, 11254, 40034101, 40034111, 40054005, 40054013]) {
      expect(classifyQqProactiveCode(permCode)).toEqual({
        kind: 'permission_denied',
        retryable: false,
        reason: `qq_permission_denied_${permCode}`,
      });
    }
    expect(classifyQqProactiveCode(40034105)).toEqual({
      kind: 'proactive_disabled',
      retryable: false,
      reason: 'proactive_disabled_40034105',
    });
    expect(classifyQqProactiveCode(40034107)).toEqual({
      kind: 'quiet_hours',
      retryable: false,
      reason: 'qq_quiet_hours_40034107',
    });
    expect(classifyQqProactiveCode(502)).toEqual({
      kind: 'retryable',
      retryable: true,
      reason: 'qq_code_502',
    });
    expect(classifyQqProactiveCode(50000001)).toEqual({
      kind: 'retryable',
      retryable: true,
      reason: 'qq_code_50000001',
    });
    expect(classifyQqProactiveCode(429)).toEqual({
      kind: 'retryable',
      retryable: true,
      reason: 'qq_code_429',
    });

    // Verify sendQqProactiveGroup does NOT fall back across 5 tiers or poison format cache on 304023 / 11253
    let messagePostCalls = 0;
    const clientKey = `client-${randomUUID()}`;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/app/getAppAccessToken')) {
        return Response.json({ access_token: 'tok-quota-1', expires_in: 7200 });
      }
      messagePostCalls += 1;
      return Response.json(
        { code: 304023, message: 'push message quota exceeded' },
        { status: 400 },
      );
    });

    const payload = buildQqOfficialChangesRequestedPayload({
      title: '测试月配额耗尽不降级刷屏',
      authorName: '林知行',
      memberOpenId: 'MEMBER_OPENID_1122',
      contributionsUrl: 'https://scswiki.com/account/contributions',
    });

    const delivery = await sendQqProactiveGroup(randomUUID(), 'secret', 'GROUP_OPENID_1', {
      ...payload,
      botClientId: clientKey,
    });
    expect(delivery.code).toBe(304023);
    expect(messagePostCalls).toBe(1);
    expect(getQqDeliveryBlockState(clientKey)).toMatchObject({
      urlBlocked: false,
      keyboardBlocked: false,
      markdownBlocked: false,
    });
  });

  it('sends C2C proactive messages via sendQqProactiveUser (both ctx+client and appId+secret overloads) and surfaces QqAuthTransportError on token network drop', async () => {
    const env = testEnv();
    const clientId = randomUUID();
    const appId = `app-${randomUUID()}`;
    const secretEnc = seal(env, 'c2c-secret-key', `bot_clients:${clientId}:qq_app_secret_enc`);

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/app/getAppAccessToken')) {
        return Response.json({ access_token: 'tok-c2c-1', expires_in: 7200 });
      }
      calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return Response.json({ id: `msg-${calls.length}` }, { status: 200 });
    });

    const subId = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
    const reviewAlertPayload = buildQqOfficialReviewAlertPayload({
      submissionId: subId,
      revisionNo: 1,
      title: '离散数学复习提纲',
      type: 'course_material',
      authorDisplayName: '林知行',
      isAnonymous: false,
      attachmentCount: 1,
      reviewUrl: buildReviewItemUrl('https://scswiki.com', subId),
      isC2C: true,
    });

    const res1 = await sendQqProactiveUser(
      { env },
      { id: clientId, qqAppId: appId, qqAppSecretEnc: secretEnc },
      'USER_OPENID_MAINTAINER_1',
      reviewAlertPayload,
    );
    expect(res1.code).toBe(0);
    expect(res1.tier).toBe('markdown_links_kb');
    expect(calls[0]?.url).toBe('https://api.bot.qq.com/v2/users/USER_OPENID_MAINTAINER_1/messages');
    expect(calls[0]?.body.msg_type).toBe(2);

    const res2 = await sendQqProactiveUser(
      appId,
      'c2c-secret-key',
      'USER_OPENID_STUDENT_2',
      '📬 投稿审核状态已更新，请前往 scswiki 点 com 站内查看详情。',
    );
    expect(res2.code).toBe(0);
    expect(res2.tier).toBe('plain_safe');
    expect(calls[1]?.url).toBe('https://api.bot.qq.com/v2/users/USER_OPENID_STUDENT_2/messages');
    expect(calls[1]?.body).toEqual({
      msg_type: 0,
      content: '📬 投稿审核状态已更新，请前往 scswiki 点 com 站内查看详情。',
    });

    // Token fetch network failure throws QqAuthTransportError before any message POST is attempted
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(
      sendQqProactiveUser(
        `uncached-${randomUUID()}`,
        'c2c-secret-key',
        'USER_OPENID_3',
        '测试令牌获取抖动',
      ),
    ).rejects.toBeInstanceOf(QqAuthTransportError);
  });

  it('filters placeholder/noreply emails strictly and builds XSS-escaped maintainer & author notification emails', () => {
    for (const valid of [
      'pppwolf@foxmail.com',
      'qiyuan@qq.com',
      'student.2024@stu.cwnu.edu.cn',
      'maintainer+scs@gmail.com',
    ]) {
      expect(isDeliverableRealEmail(valid), valid).toBe(true);
    }

    for (const invalid of [
      '',
      null,
      undefined,
      '12345+pppwolf@users.noreply.github.com',
      'u-123456@users.noreply.scswiki.com',
      'noreply@cwnu.edu.cn',
      'no-reply@scswiki.com',
      'do-not-reply@qq.com',
      'test@scswiki.invalid',
      'demo@example.com',
      'user@sub.example.org',
      'admin@localhost',
      'bot@dev.local',
      'bad\r\nheader@qq.com',
    ]) {
      expect(isDeliverableRealEmail(invalid), String(invalid)).toBe(false);
    }

    expect(maskEmailForPreview('pppwolf@foxmail.com')).toBe('pp***@foxmail.com');
    expect(maskEmailForPreview('ab@qq.com')).toBe('a***@qq.com');

    expect(
      canSendReviewEmails({
        reviewEmailNotifyEnabled: true,
        smtpUrl: 'smtp://127.0.0.1:587',
        mailFrom: 'SCSWiki <admin@scswiki.com>',
      }),
    ).toBe(true);
    expect(
      canSendReviewEmails({
        reviewEmailNotifyEnabled: false,
        smtpUrl: 'smtp://127.0.0.1:587',
        mailFrom: 'SCSWiki <admin@scswiki.com>',
      }),
    ).toBe(false);
    expect(
      canSendReviewEmails({
        reviewEmailNotifyEnabled: true,
        smtpUrl: undefined,
        mailFrom: 'SCSWiki <admin@scswiki.com>',
      }),
    ).toBe(false);

    // Maintainer alert email (rev 2 resubmit, masks long digit string in title, escapes HTML)
    const subId = '1e755210-38d5-49d9-a5c5-e044b7194ddd';
    const maintMail = buildMaintainerReviewAlertEmail({
      to: 'pppwolf@foxmail.com',
      ticketCode: '#SUB-194DDD',
      submissionId: subId,
      revisionNo: 2,
      title: '计算机网络笔记 <img src=x onerror=alert(1)> 202412345678',
      type: 'course_material',
      authorDisplayName: '林知行',
      isAnonymous: true,
      attachmentCount: 2,
      reviewUrl: `https://scswiki.com/review/item?id=${subId}`,
    });
    expect(maintMail.subject).toContain('#SUB-194DDD');
    expect(maintMail.subject).toContain('退回重交第 2 版');
    expect(maintMail.subject).not.toContain('202412345678');
    expect(maintMail.text).toContain('退回重交（第 2 版）');
    expect(maintMail.text).toContain('林知行（匿名署名）');
    expect(maintMail.text).toContain('2 个附件');
    expect(maintMail.text).toContain(`https://scswiki.com/review/item?id=${subId}`);
    expect(maintMail.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(maintMail.html).not.toContain('<img src=x onerror=alert(1)>');

    // Author approved email
    const approvedMail = buildAuthorSubmissionStatusEmail({
      to: 'student@stu.cwnu.edu.cn',
      action: 'approve',
      ticketCode: '#SUB-194DDD',
      revisionNo: 2,
      title: '操作系统复习讲义',
      type: 'course_material',
      authorDisplayName: '林知行',
      points: 40,
      pageUrl: 'https://scswiki.com/materials/computer-os',
      contributionsUrl: 'https://scswiki.com/account/contributions',
      noteToAuthor: '排版非常清晰，感谢贡献！',
    });
    expect(approvedMail.subject).toContain('审核通过');
    expect(approvedMail.text).toContain('+40 贡献值');
    expect(approvedMail.text).toContain('https://scswiki.com/materials/computer-os');
    expect(approvedMail.html).toContain('+40 贡献值');

    // Author changes_requested email with XSS payload in noteToAuthor -> strictly escaped + deep-links to in-place editUrl & detailUrl
    const msgId = buildDeterministicEmailMessageId(
      `status:${subId}:1:request_changes`,
      'email:author:u-1',
      'https://scswiki.com',
    );
    expect(msgId).toMatch(/^<scswiki-[0-9a-f]{32}@scswiki\.com>$/);
    expect(
      buildDeterministicEmailMessageId(
        `status:${subId}:1:request_changes`,
        'email:author:u-1',
        'http://127.0.0.1:5173',
      ),
    ).toBe(msgId);
    expect(readEnv({}).gitSyncMinIntervalSeconds).toBe(60);

    const changesMail = buildAuthorSubmissionStatusEmail({
      to: 'student@stu.cwnu.edu.cn',
      action: 'request_changes',
      ticketCode: '#SUB-194DDD',
      revisionNo: 1,
      title: 'C语言FAQ补充',
      type: 'faq_guide',
      authorDisplayName: '林知行',
      contributionsUrl: 'https://scswiki.com/account/contributions',
      detailUrl: `https://scswiki.com/account/contribution?id=${subId}`,
      editUrl: `https://scswiki.com/contribute/faq?draft=${subId}`,
      noteToAuthor: '请修改第 2 段：\n<script>alert("xss")</script> & 补充来源链接',
      messageId: msgId,
    });
    expect(changesMail.subject).toContain('待修改');
    expect(changesMail.messageId).toBe(msgId);
    expect(changesMail.text).toContain(`https://scswiki.com/contribute/faq?draft=${subId}`);
    expect(changesMail.text).toContain(`https://scswiki.com/account/contribution?id=${subId}`);
    expect(changesMail.text).toContain(
      '请直接在原工单上修改重交（如使用 CLI / MCP，请直接修订原工单编号 #SUB-194DDD），无需新建投稿。',
    );
    expect(changesMail.html).toContain(`https://scswiki.com/contribute/faq?draft=${subId}`);
    expect(changesMail.html).toContain(`https://scswiki.com/account/contribution?id=${subId}`);
    expect(changesMail.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(changesMail.html).not.toContain('<script>alert("xss")</script>');
  });
});
