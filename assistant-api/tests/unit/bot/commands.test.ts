import { randomUUID } from 'node:crypto';
import { QqUnsafeError, assertQqSafe, botCommandRequestSchema } from '@scswiki/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCommand, type Input } from '../../../src/bot/dispatcher';
import { format, helpText } from '../../../src/bot/format';
import { sendQq } from '../../../src/integrations/qq-official';

describe('QQ Bot slash command parser, help output & assertQqSafe', () => {
  it('parses primary English slash commands, aliases, case-insensitivity, NFKC, and trim', () => {
    const cases: Array<[string, Input]> = [
      // 1. /help & aliases & fallbacks
      ['/help', { command: 'help' }],
      ['/HELP', { command: 'help' }],
      ['  ／Ｈｅｌｐ  ', { command: 'help' }],
      ['/帮助', { command: 'help' }],
      ['', { command: 'help' }],
      ['   \t\n  ', { command: 'help' }],
      ['/unknown', { command: 'help' }],
      ['/unknown arg', { command: 'help' }],

      // 2. /docs <课程> & aliases (/materials, /course, /资料, #M-...)
      ['/docs 操作系统', { command: 'materials', arg: '操作系统' }],
      ['/DOCS C++ 程序设计', { command: 'materials', arg: 'C++ 程序设计' }],
      ['  ／ＤＯＣＳ　　操作系统  ', { command: 'materials', arg: '操作系统' }],
      ['/materials 计算机网络', { command: 'materials', arg: '计算机网络' }],
      ['/Materials 数据结构', { command: 'materials', arg: '数据结构' }],
      ['/course 编译原理', { command: 'materials', arg: '编译原理' }],
      ['/COURSE 离散数学', { command: 'materials', arg: '离散数学' }],
      ['/资料 操作系统', { command: 'materials', arg: '操作系统' }],
      ['#M-OS', { command: 'materials', arg: '#M-OS' }],
      ['#m-os', { command: 'materials', arg: '#m-os' }],
      ['＃ｍ－ｏｓ', { command: 'materials', arg: '#m-os' }],
      ['/docs', { command: 'help' }],
      ['/materials', { command: 'help' }],
      ['/course', { command: 'help' }],
      ['/资料', { command: 'help' }],

      // 3. /events [关键词] & aliases (/event, /活动, /赛事, #E-...)
      ['/events', { command: 'events', arg: '' }],
      ['/events ICPC', { command: 'events', arg: 'ICPC' }],
      ['/EVENTS 蓝桥杯', { command: 'events', arg: '蓝桥杯' }],
      ['／ｅｖｅｎｔｓ　ＩＣＰＣ', { command: 'events', arg: 'ICPC' }],
      ['/event', { command: 'events', arg: '' }],
      ['/Event ICPC', { command: 'events', arg: 'ICPC' }],
      ['/活动', { command: 'events', arg: '' }],
      ['/活动 ICPC', { command: 'events', arg: 'ICPC' }],
      ['/赛事', { command: 'events', arg: '' }],
      ['/赛事 挑战杯', { command: 'events', arg: '挑战杯' }],
      ['#E-ICPC', { command: 'events', arg: '#E-ICPC' }],
      ['#e-icpc', { command: 'events', arg: '#e-icpc' }],

      // 4. /guide <关键词> & aliases (/service, /find, /search, /服务, /找, #P-...)
      ['/guide 转专业', { command: 'page_lookup', arg: '转专业' }],
      ['/GUIDE 报到', { command: 'page_lookup', arg: '报到' }],
      ['/service 选课', { command: 'page_lookup', arg: '选课' }],
      ['/Service 奖学金', { command: 'page_lookup', arg: '奖学金' }],
      ['/find 宿舍', { command: 'page_lookup', arg: '宿舍' }],
      ['/FIND 校园网', { command: 'page_lookup', arg: '校园网' }],
      ['/search 自习室', { command: 'page_lookup', arg: '自习室' }],
      ['/Search 图书馆', { command: 'page_lookup', arg: '图书馆' }],
      ['/服务 转专业', { command: 'page_lookup', arg: '转专业' }],
      ['/找 报到', { command: 'page_lookup', arg: '报到' }],
      ['#P-START-SH', { command: 'page_lookup', arg: '#P-START-SH' }],
      ['#p-start-sh', { command: 'page_lookup', arg: '#p-start-sh' }],
      ['/guide', { command: 'help' }],
      ['/service', { command: 'help' }],
      ['/find', { command: 'help' }],
      ['/search', { command: 'help' }],
      ['/服务', { command: 'help' }],
      ['/找', { command: 'help' }],

      // 5. /ask <问题> & aliases (/q, /问, @机器人, non-slash messages)
      ['/ask 死锁的必要条件', { command: 'ask', arg: '死锁的必要条件' }],
      ['/ASK 什么是银行家算法？', { command: 'ask', arg: '什么是银行家算法?' }],
      ['/q 死锁的必要条件', { command: 'ask', arg: '死锁的必要条件' }],
      ['/Q 页面置换算法有哪些', { command: 'ask', arg: '页面置换算法有哪些' }],
      ['/问 死锁的必要条件', { command: 'ask', arg: '死锁的必要条件' }],
      ['@机器人 死锁的必要条件', { command: 'ask', arg: '死锁的必要条件' }],
      ['死锁的四个必要条件是什么？', { command: 'ask', arg: '死锁的四个必要条件是什么?' }],
      ['/ask', { command: 'help' }],
      ['/q', { command: 'help' }],
      ['/问', { command: 'help' }],
      ['@机器人', { command: 'help' }],

      // 6. /rank [all|总榜] & aliases (/top, /leaderboard, /榜, /排行)
      ['/rank', { command: 'leaderboard', all: false }],
      ['/RANK', { command: 'leaderboard', all: false }],
      ['/rank all', { command: 'leaderboard', all: true }],
      ['/rank ALL', { command: 'leaderboard', all: true }],
      ['/RANK All', { command: 'leaderboard', all: true }],
      ['／ｒａｎｋ　ＡＬＬ', { command: 'leaderboard', all: true }],
      ['/rank 总榜', { command: 'leaderboard', all: true }],
      ['/top', { command: 'leaderboard', all: false }],
      ['/top all', { command: 'leaderboard', all: true }],
      ['/TOP ALL', { command: 'leaderboard', all: true }],
      ['/top 总榜', { command: 'leaderboard', all: true }],
      ['/leaderboard', { command: 'leaderboard', all: false }],
      ['/leaderboard all', { command: 'leaderboard', all: true }],
      ['/Leaderboard 总榜', { command: 'leaderboard', all: true }],
      ['/榜', { command: 'leaderboard', all: false }],
      ['/榜 总榜', { command: 'leaderboard', all: true }],
      ['/榜 all', { command: 'leaderboard', all: true }],
      ['/排行', { command: 'leaderboard', all: false }],
      ['/排行 总榜', { command: 'leaderboard', all: true }],
      ['/排行 ALL', { command: 'leaderboard', all: true }],
      ['/rank invalid', { command: 'help' }],
      ['/榜 2026-Fall', { command: 'help' }],

      // 7. /me & aliases (/points, /profile, /我的贡献, /我的)
      ['/me', { command: 'qq_binding' }],
      ['/ME', { command: 'qq_binding' }],
      ['/points', { command: 'qq_binding' }],
      ['/POINTS', { command: 'qq_binding' }],
      ['/profile', { command: 'qq_binding' }],
      ['/Profile', { command: 'qq_binding' }],
      ['/我的贡献', { command: 'qq_binding' }],
      ['/我的', { command: 'qq_binding' }],

      // 8. /bind <6位码> & alias (/绑定)
      ['/bind 7KX2QM', { command: 'bind', arg: '7KX2QM' }],
      ['/Bind 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['/BIND 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['  ／Ｂｉｎｄ　７ｋｘ２ｑｍ  ', { command: 'bind', arg: '7KX2QM' }],
      ['/绑定 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['/bind', { command: 'help' }],
      ['/绑定', { command: 'help' }],

      // 9. /unbind & alias (/解绑)
      ['/unbind', { command: 'unbind' }],
      ['/UNBIND', { command: 'unbind' }],
      ['／ｕｎｂｉｎｄ', { command: 'unbind' }],
      ['/解绑', { command: 'unbind' }],
    ];

    for (const [input, expected] of cases) {
      expect(parseCommand(input), `parseCommand(${JSON.stringify(input)})`).toEqual(expected);
    }
  });

  it('formats standard and qq_official_safe help and hint messages and passes assertQqSafe', () => {
    const reqId = randomUUID();
    const expectedSafeHelp = [
      'SCSWiki 助手',
      '/docs 操作系统',
      '/events ICPC',
      '/guide 转专业',
      '/ask 死锁的必要条件',
      '/rank ｜ /me ｜ /bind 6位码',
    ].join('\n');
    expect(helpText).toBe(expectedSafeHelp);

    const stdHelp = format('help', 'standard', reqId, {
      text: helpText,
      link: '👉 https://scswiki.com',
    });
    expect(stdHelp.envelope.text).toBe(`${expectedSafeHelp}\n👉 https://scswiki.com`);

    const safeHelp = format('help', 'qq_official_safe', reqId, {
      text: helpText,
      link: '',
    });
    expect(safeHelp.envelope.text).toBe(expectedSafeHelp);
    expect(assertQqSafe(safeHelp.envelope)).toBe(safeHelp.body);

    // Verify all user-facing hint & error messages pass assertQqSafe in qq_official_safe mode
    const safeHints: Array<{
      command: 'qq_binding' | 'bind' | 'unbind' | 'ask' | 'page_lookup';
      text: string;
    }> = [
      {
        command: 'qq_binding',
        text: '还没有绑定 SCSWiki 账号。登录站点后在「账号 → QQ 绑定」获取绑定码，再发送：/bind 6位码',
      },
      {
        command: 'bind',
        text: '✅ 绑定成功，已关联到「林同学」。发送 /me 查看贡献。',
      },
      {
        command: 'bind',
        text: '这个 QQ 已绑定其他账号，请先发送 /unbind。',
      },
      {
        command: 'bind',
        text: '绑定码无效或已过期，请在站点重新获取。',
      },
      {
        command: 'bind',
        text: '绑定账号数量已达上限。',
      },
      {
        command: 'unbind',
        text: '已解除绑定。需要时可在站点「账号 → QQ 绑定」重新获取绑定码。',
      },
      {
        command: 'unbind',
        text: '当前没有绑定的账号。',
      },
      {
        command: 'ask',
        text: '问题长度应为 2 到 200 字。',
      },
      {
        command: 'page_lookup',
        text: '关键词请控制在 40 字以内。',
      },
    ];

    for (const item of safeHints) {
      const reply = format(item.command, 'qq_official_safe', randomUUID(), { text: item.text }, [
        '🎉 恭喜！你投稿的《操作系统复习笔记》已通过审核，+25 分。',
      ]);
      expect(reply.envelope.text).not.toBe('内容暂时无法在 QQ 中展示，请到 SCSWiki 站内搜索查看。');
      expect(reply.envelope.meta.degraded).toBe(false);
      expect(assertQqSafe(reply.envelope)).toBe(reply.body);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates only human-visible { content } in sendQq and allows 140+ char Tencent msg_id containing .ab', async () => {
    const longMsgId = 'ROBOT1.ab_' + 'X'.repeat(130);
    expect(longMsgId).toHaveLength(140);

    // botCommandRequestSchema also accepts 137-512 char Tencent IDs across messageId/externalUserId/externalGroupId
    const parsedReq = botCommandRequestSchema.parse({
      text: '/help',
      messageId: longMsgId,
      externalUserId: 'MEMBER_OPENID_' + 'U'.repeat(130),
      externalUserKind: 'member_openid',
      externalGroupId: 'GROUP_OPENID_' + 'G'.repeat(130),
      outputMode: 'qq_official_safe',
    });
    expect(parsedReq.messageId).toBe(longMsgId);

    const capturedBodies: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.bot.qq.com/app/getAppAccessToken') {
        return new Response(JSON.stringify({ access_token: 'tok-unit-1', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      capturedBodies.push(String(init?.body ?? ''));
      return new Response(JSON.stringify({ id: 'ok-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const code = await sendQq(
      'app-unit-140',
      'secret-unit-140',
      { kind: 'groups', id: 'GROUP_OPENID_1', messageId: longMsgId },
      helpText,
    );
    expect(code).toBe(0);
    expect(capturedBodies).toHaveLength(1);
    const bodyJson = JSON.parse(capturedBodies[0]!) as {
      msg_type: number;
      content: string;
      msg_id: string;
      msg_seq: number;
    };
    expect(bodyJson).toEqual({
      msg_type: 0,
      content: helpText,
      msg_id: longMsgId,
      msg_seq: 1,
    });

    // Unsafe content MUST still be rejected before any network call
    await expect(
      sendQq(
        'app-unit-140',
        'secret-unit-140',
        { kind: 'groups', id: 'GROUP_OPENID_1', messageId: longMsgId },
        '访问 https://scswiki.com 查看',
      ),
    ).rejects.toBeInstanceOf(QqUnsafeError);
    expect(capturedBodies).toHaveLength(1);
  });
});
