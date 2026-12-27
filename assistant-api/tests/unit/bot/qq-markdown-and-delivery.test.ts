import { randomUUID } from 'node:crypto';
import { QqUnsafeError, assertQqSafe } from '@scswiki/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { botNoBasisText } from '../../../src/bot/ask';
import { format, helpText, linkLine, location } from '../../../src/bot/format';
import {
  buildQqErrorMarkdown,
  buildQqMarkdown,
  ensureSafeMarkdown,
} from '../../../src/bot/qq-markdown';
import {
  QQ_BLOCK_CACHE_TTL_MS,
  getQqDeliveryBlockState,
  resetQqDeliveryState,
  sendQq,
  sendQqSmart,
} from '../../../src/integrations/qq-official';

const SITE_ORIGIN = 'https://scswiki.com';

/**
 * Validates Tencent's official 2026/04/23 QQ Bot Markdown rules:
 * - Non-empty and never starts with whitespace (50041 prevention)
 * - Starts with a `## ` heading
 * - Zero backticks (`) or code fences (```)
 * - Zero Markdown table rows (`| a | b |`)
 * - Blank line (`\n\n`) before every `- ` unordered list, `1. ` ordered list, `***` divider, and `> ` blockquote
 */
function assertTencentMarkdownSyntax(markdown: string, label: string) {
  expect(markdown.length, `${label}: non-empty`).toBeGreaterThan(0);
  expect(/^\s/.test(markdown), `${label}: must not start with whitespace (50041)`).toBe(false);
  expect(markdown.startsWith('## '), `${label}: starts with ## heading`).toBe(true);
  expect(markdown.includes('`'), `${label}: must contain zero backticks`).toBe(false);
  expect(/^\s*\|.+\|\s*$/m.test(markdown), `${label}: must contain zero Markdown tables`).toBe(
    false,
  );

  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const prev = i > 0 ? lines[i - 1]! : '';
    const next = i + 1 < lines.length ? lines[i + 1]! : '';

    if (line.startsWith('- ')) {
      expect(
        prev === '' || prev.startsWith('- '),
        `${label} line ${i + 1}: unordered list item "${line}" must be preceded by blank line or "- ", got "${prev}"`,
      ).toBe(true);
    }
    if (/^\d+\. /.test(line)) {
      expect(
        prev === '' || /^\d+\. /.test(prev),
        `${label} line ${i + 1}: ordered list item "${line}" must be preceded by blank line or ordered item, got "${prev}"`,
      ).toBe(true);
    }
    if (line === '***') {
      expect(prev, `${label} line ${i + 1}: *** must be preceded by blank line`).toBe('');
      expect(next, `${label} line ${i + 1}: *** must be followed by blank line`).toBe('');
    }
    if (line.startsWith('> ')) {
      expect(
        prev === '' || prev.startsWith('> '),
        `${label} line ${i + 1}: blockquote "${line}" must be preceded by blank line or "> ", got "${prev}"`,
      ).toBe(true);
    }
  }
}

function assertValidTier1Links(markdownWithLinks: string, label: string) {
  const linkMatches = [...markdownWithLinks.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];
  expect(linkMatches.length, `${label}: Tier 1 must have clickable Markdown links`).toBeGreaterThan(
    0,
  );
  for (const [, linkText, rawUrl] of linkMatches) {
    expect(linkText!.startsWith('🔗'), `${label}: link label "${linkText}" starts with 🔗`).toBe(
      true,
    );
    const parsed = new URL(rawUrl!);
    expect(parsed.origin, `${label}: link origin`).toBe(SITE_ORIGIN);
  }
}

function assertMarkdownPair(
  pair: { markdownWithLinks: string; markdownSafe: string },
  label: string,
) {
  assertTencentMarkdownSyntax(pair.markdownWithLinks, `${label} [Tier 1 links]`);
  assertValidTier1Links(pair.markdownWithLinks, `${label} [Tier 1 links]`);
  assertTencentMarkdownSyntax(pair.markdownSafe, `${label} [Tier 2 safe]`);
  expect(
    () => assertQqSafe({ content: pair.markdownSafe }),
    `${label} [Tier 2 assertQqSafe]`,
  ).not.toThrow();
  expect(
    () => assertQqSafe({ text: pair.markdownSafe }),
    `${label} [Tier 2 assertQqSafe text]`,
  ).not.toThrow();
}

describe('Native QQ Markdown formatter (qq-markdown.ts) across all 9 commands & edge states', () => {
  it('formats all 9 commands with valid https://scswiki.com/... links in Tier 1, blank lines before lists, zero backticks/tables, and 100% assertQqSafe Tier 2', () => {
    const celebration = [
      '🎉 恭喜！你投稿的《访问 https://scswiki.com 与 Node.js `main.py` 讲义》已通过审核，+30 分。',
    ];

    // 1. /help
    const helpEnv = format(
      'help',
      'qq_official_safe',
      randomUUID(),
      { text: helpText },
      celebration,
    ).envelope;
    const helpMd = buildQqMarkdown(helpEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(helpMd, 'help');
    expect(helpMd.markdownWithLinks).toContain('- **/docs 操作系统** — 检索课程资料');
    expect(helpMd.markdownWithLinks).toContain('**/rank all**');
    expect(helpMd.markdownWithLinks).toContain('[🔗访问 SCSWiki 知识库](https://scswiki.com)');
    expect(helpMd.markdownWithLinks).toContain('\n\n> 🎉 恭喜！');
    expect(helpMd.markdownSafe).toContain('**#M-OS**');
    expect(helpMd.markdownSafe).toContain('\n\n> 🎉 恭喜！');

    // 2. /docs (materials) — found, multi-course, empty, validation error
    const osLoc = location('/materials/computer-os', '计算机操作系统', SITE_ORIGIN);
    const cnLoc = location('/materials/computer-network', '计算机网络原理', SITE_ORIGIN);
    const matEnv = format(
      'materials',
      'qq_official_safe',
      randomUUID(),
      {
        total: 5,
        items: [
          {
            title: '操作系统期末复习提纲 `2026`',
            course: '计算机操作系统',
            format: 'PDF',
            sizeLabel: '4.2 MB',
            ...osLoc,
          },
          {
            title: '计算机网络复习讲义 Node.js',
            course: '计算机网络原理',
            format: 'PDF',
            sizeLabel: '6.8 MB',
            ...cnLoc,
          },
        ],
        text: [
          '📚 课程资料 · 计算机操作系统（共 5 份）',
          '1. 操作系统期末复习提纲（PDF · 4.2 MB）',
          '2. 计算机网络复习讲义（PDF · 6.8 MB）',
        ].join('\n'),
        link: linkLine(osLoc, true),
      },
      celebration,
    ).envelope;
    const matMd = buildQqMarkdown(matEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(matMd, 'materials found');
    expect(matMd.markdownWithLinks).toContain('## 📚 课程资料 · 计算机操作系统（共 5 份）');
    expect(matMd.markdownWithLinks).toContain(
      '[🔗SCSWiki 资料库 › 操作系统](https://scswiki.com/materials/computer-os)（搜索码 **#M-OS**）',
    );
    expect(matMd.markdownWithLinks).toContain(
      '[🔗打开计算机操作系统资料页](https://scswiki.com/materials/computer-os)',
    );
    expect(matMd.markdownWithLinks).toContain(
      '[🔗打开计算机网络原理资料页](https://scswiki.com/materials/computer-network)',
    );
    expect(matMd.markdownSafe).toContain(
      '> 📍 来源：SCSWiki 资料库 › 操作系统\n> 🔎 站内搜索码：**#M-OS**',
    );

    const matEmptyEnv = format('materials', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '📚 课程资料检索\n暂未找到与「量子物理」匹配的课程资料，换个课程名称或搜索码（如 #M-OS）再试吧。',
    }).envelope;
    const matEmptyMd = buildQqMarkdown(matEmptyEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(matEmptyMd, 'materials empty');
    expect(matEmptyMd.markdownWithLinks).toContain('**#M-OS**');

    // 3. /events — found & empty
    const icpcLoc = location('/events/icpc', '国际大学生程序设计竞赛（ICPC）', SITE_ORIGIN);
    const evtEnv = format('events', 'qq_official_safe', randomUUID(), {
      total: 1,
      items: [
        {
          title: '国际大学生程序设计竞赛（ICPC）',
          kind: 'competition',
          topic: '算法竞赛',
          schedule: '每年 9—12 月区域赛',
          needsReview: true,
          ...icpcLoc,
        },
      ],
      text: '🏆 竞赛与活动 · ICPC（共 1 项）\n1. 国际大学生程序设计竞赛（ICPC）\n• 安排：每年 9—12 月区域赛（待核验）',
      link: linkLine(icpcLoc, true),
    }).envelope;
    const evtMd = buildQqMarkdown(evtEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(evtMd, 'events found');
    expect(evtMd.markdownWithLinks).toContain('[🔗赛事详情](https://scswiki.com/events/icpc)');
    expect(evtMd.markdownWithLinks).toContain('（待核验）');
    expect(evtMd.markdownSafe).toContain('**#E-ICPC**');

    const evtEmptyEnv = format('events', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '🏆 竞赛与活动\n暂未找到与「马术」相关的竞赛或活动，可发送 /events 查看全部常设赛事。',
    }).envelope;
    assertMarkdownPair(buildQqMarkdown(evtEmptyEnv, { siteOrigin: SITE_ORIGIN }), 'events empty');

    // 4. /guide (page_lookup) — found & empty
    const shLoc = location('/start/sh', '新生作息生活', SITE_ORIGIN);
    const pageEnv = format('page_lookup', 'qq_official_safe', randomUUID(), {
      total: 1,
      items: [
        {
          title: '新生作息生活',
          summary: '宿舍门禁、熄灯断电与热水供应时间说明',
          ...shLoc,
        },
      ],
      text: '🧭 校园指南检索 · 作息（共 1 篇）\n1. 新生作息生活\n• 摘要：宿舍门禁、熄灯断电与热水供应时间说明',
      link: linkLine(shLoc, true),
    }).envelope;
    const pageMd = buildQqMarkdown(pageEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(pageMd, 'page_lookup found');
    expect(pageMd.markdownWithLinks).toContain(
      '[🔗SCSWiki 新生专题 › 新生作息生活](https://scswiki.com/start/sh)（搜索码 **#P-START-SH**）',
    );
    expect(pageMd.markdownWithLinks).toContain('[🔗阅读指南](https://scswiki.com/start/sh)');

    const pageEmptyEnv = format('page_lookup', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '🧭 校园指南检索\n暂未找到与「星际穿越」匹配的指南页面，换个关键词或发送 /ask 星际穿越 试试吧。',
    }).envelope;
    assertMarkdownPair(
      buildQqMarkdown(pageEmptyEnv, { siteOrigin: SITE_ORIGIN }),
      'page_lookup empty',
    );

    // 5. /rank (leaderboard) — populated (with unsafe displayName) & empty
    const lbLoc = location('/leaderboard/', '贡献榜', SITE_ORIGIN);
    const rankEnv = format('leaderboard', 'qq_official_safe', randomUUID(), {
      items: [
        { rank: 1, displayName: '林https://a.cn Node.js 10.0.0.1', points: 120 },
        { rank: 2, displayName: '陈同学', points: 85 },
      ],
      text: '🏅 共建贡献榜 · 2026 秋季学期贡献榜\n1. 林同学 · 120 分\n2. 陈同学 · 85 分',
      link: linkLine(lbLoc, true),
    }).envelope;
    const rankMd = buildQqMarkdown(rankEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(rankMd, 'leaderboard found');
    expect(rankMd.markdownWithLinks).toContain(
      '[🔗SCSWiki › 贡献榜](https://scswiki.com/leaderboard/)（搜索码 **#P-LEADERBOARD**）',
    );
    expect(rankMd.markdownSafe).toContain('**120** 分');

    const rankEmptyEnv = format('leaderboard', 'qq_official_safe', randomUUID(), {
      items: [],
      text: '🏅 共建贡献榜 · 贡献总榜\n• 当前榜单暂无积分记录，欢迎到站内提交贡献赢取积分！',
      link: linkLine(lbLoc, true),
    }).envelope;
    assertMarkdownPair(
      buildQqMarkdown(rankEmptyEnv, { siteOrigin: SITE_ORIGIN }),
      'leaderboard empty',
    );

    // 6. /me (qq_binding) — private bound, group bound, unbound
    const mePrivateEnv = format(
      'qq_binding',
      'qq_official_safe',
      randomUUID(),
      {
        items: [
          {
            displayName: '林同学',
            totalPoints: 155,
            semester: '2026-Fall',
            semesterPoints: 120,
            semesterRank: 1,
            pendingSubmissions: 2,
            breadcrumb: 'SCSWiki → 账号 → 我的贡献',
          },
        ],
        text: [
          '👤 我的共建名片 · 林同学',
          '• 本学期贡献：120 分（第 1 名）',
          '• 累计总贡献：155 分',
          '• 待审投稿：2 篇',
        ].join('\n'),
        link: '📍 来源：SCSWiki › 账号 › 我的贡献',
      },
      celebration,
    ).envelope;
    const mePrivateMd = buildQqMarkdown(mePrivateEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(mePrivateMd, 'qq_binding private bound');
    expect(mePrivateMd.markdownWithLinks).toContain('- **本学期贡献**：120 分（第 1 名）');
    expect(mePrivateMd.markdownWithLinks).toContain(
      '[🔗SCSWiki › 账号 › 我的贡献](https://scswiki.com/account/)（搜索码 **#P-ACCOUNT**）',
    );
    expect(mePrivateMd.markdownWithLinks).toContain('\n\n> 🎉 恭喜！');

    const meGroupEnv = format('qq_binding', 'qq_official_safe', randomUUID(), {
      text: '👤 我的共建名片 · 林同学\n• 本学期贡献：120 分\n• 累计总贡献：155 分',
    }).envelope;
    const meGroupMd = buildQqMarkdown(meGroupEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(meGroupMd, 'qq_binding group bound');
    expect(meGroupMd.markdownWithLinks).not.toContain('待审投稿');
    expect(meGroupMd.markdownWithLinks).not.toContain('/account/');

    const meUnboundEnv = format('qq_binding', 'qq_official_safe', randomUUID(), {
      text: [
        '👤 我的共建名片',
        '还没有绑定 SCSWiki 账号。',
        '• 登录站点后在「账号 › QQ 绑定」获取 6 位绑定码',
        '• 在此处发送：/bind 6位码',
      ].join('\n'),
    }).envelope;
    const meUnboundMd = buildQqMarkdown(meUnboundEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(meUnboundMd, 'qq_binding unbound');
    expect(meUnboundMd.markdownWithLinks).toContain('**/bind 6位码**');

    // 7. /bind — success & user error
    const bindOkEnv = format('bind', 'qq_official_safe', randomUUID(), {
      items: [{ displayName: '林同学' }],
      text: '✅ 账号绑定成功\n• 已关联到「林同学」\n• 发送 /me 查看贡献与名片，发送 /unbind 可随时解除绑定。',
    }).envelope;
    const bindOkMd = buildQqMarkdown(bindOkEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(bindOkMd, 'bind ok');
    expect(bindOkMd.markdownWithLinks).toContain('## ✅ 账号绑定成功');
    expect(bindOkMd.markdownWithLinks).toContain('**/me**');
    expect(bindOkMd.markdownWithLinks).toContain('**/unbind**');

    const bindErrEnv = format('bind', 'qq_official_safe', randomUUID(), {
      text: '这个 QQ 已绑定其他账号，请先发送 /unbind。',
    }).envelope;
    const bindErrMd = buildQqMarkdown(bindErrEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(bindErrMd, 'bind error');
    expect(bindErrMd.markdownWithLinks).toContain('**/unbind**');

    // 8. /unbind — unbound ok & not bound hint
    const unbindOkEnv = format('unbind', 'qq_official_safe', randomUUID(), {
      text: '🔓 已解除绑定\n• 需要时可在站点「账号 › QQ 绑定」重新获取绑定码。',
    }).envelope;
    assertMarkdownPair(buildQqMarkdown(unbindOkEnv, { siteOrigin: SITE_ORIGIN }), 'unbind ok');

    const unbindNoneEnv = format('unbind', 'qq_official_safe', randomUUID(), {
      text: '🔓 账号解绑提示\n• 当前没有绑定的账号。如需关联，请登录站点进入「账号 › QQ 绑定」获取 6 位码后发送：/bind 6位码',
    }).envelope;
    assertMarkdownPair(buildQqMarkdown(unbindNoneEnv, { siteOrigin: SITE_ORIGIN }), 'unbind none');

    // 9. /ask — normal AI answer, degraded extract, no-basis empty, privacy boundary, validation error
    const askAiEnv = format(
      'ask',
      'qq_official_safe',
      randomUUID(),
      {
        text: [
          '💡 知识库解答',
          '西华师范大学宿舍门禁按冬夏作息区分：',
          '• 冬季作息（10月1日—4月30日）：周日至周四 06:00~22:30，周五至周六 06:00~23:00',
          '- 夏季作息: 周日至周四 06:00~23:00，周五至周六 06:00~23:30',
          '• 06:00 开门，熄灯断电时间为当晚门禁时间顺延 30 分钟。',
        ].join('\n'),
        items: [{ title: '新生作息生活', ...shLoc }],
        link: linkLine(shLoc, true),
        degraded: false,
      },
      celebration,
    ).envelope;
    const askAiMd = buildQqMarkdown(askAiEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(askAiMd, 'ask AI answer');
    expect(askAiMd.markdownWithLinks).toContain(
      '## 💡 知识库解答\n\n西华师范大学宿舍门禁按冬夏作息区分：\n\n- **冬季作息（10月1日—4月30日）**：周日至周四 06:00~22:30',
    );
    expect(askAiMd.markdownWithLinks).toContain('- **夏季作息**：周日至周四 06:00~23:00');
    // Time "06:00 开门..." without a label key must NOT be split on ":"
    expect(askAiMd.markdownWithLinks).toContain(
      '- 06:00 开门，熄灯断电时间为当晚门禁时间顺延 30 分钟。',
    );
    expect(askAiMd.markdownWithLinks).toContain(
      '\n\n***\n\n> 📍 来源：[🔗SCSWiki 新生专题 › 新生作息生活](https://scswiki.com/start/sh)（搜索码 **#P-START-SH**）',
    );
    expect(askAiMd.markdownSafe).toContain(
      '\n\n***\n\n> 📍 来源：SCSWiki 新生专题 › 新生作息生活\n> 🔎 站内搜索码：**#P-START-SH**',
    );
    expect(askAiMd.markdownSafe).toContain('\n\n> 🎉 恭喜！');

    const askExtractEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '📄 站内原文摘录\n• 断电（熄灯）时间：门禁时间往后推 30 分钟。',
      items: [{ title: '新生作息生活', ...shLoc }],
      link: linkLine(shLoc, true),
      degraded: true,
    }).envelope;
    const askExtractMd = buildQqMarkdown(askExtractEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(askExtractMd, 'ask degraded extract');
    expect(
      askExtractMd.markdownWithLinks.startsWith('## 📄 站内原文摘录\n\n- **断电（熄灯）时间**：'),
    ).toBe(true);

    const askEmptyEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: botNoBasisText,
      degraded: true,
    }).envelope;
    const askEmptyMd = buildQqMarkdown(askEmptyEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(askEmptyMd, 'ask empty');
    expect(askEmptyMd.markdownWithLinks.startsWith('## 🔎 暂未找到相关记录\n\n')).toBe(true);
    expect(askEmptyMd.markdownWithLinks).toContain('**/ask 转专业条件**');

    const askPrivacyEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '🛡️ 隐私与安全提醒\n本站不收录任何个人隐私信息、联系方式或内部系统地址。',
    }).envelope;
    const askPrivacyMd = buildQqMarkdown(askPrivacyEnv, { siteOrigin: SITE_ORIGIN });
    assertMarkdownPair(askPrivacyMd, 'ask privacy');
    expect(askPrivacyMd.markdownWithLinks).toContain('https://scswiki.com/about/privacy-boundary');

    const askInvalidEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '问题长度应为 2 到 200 字。',
    }).envelope;
    assertMarkdownPair(
      buildQqMarkdown(askInvalidEnv, { siteOrigin: SITE_ORIGIN }),
      'ask invalid length',
    );

    // Top-level webhook error card + adversarial ensureSafeMarkdown guarantee
    assertMarkdownPair(
      buildQqErrorMarkdown(
        '请求过于频繁，请稍后再试（https://scswiki.com `Node.js`）。',
        SITE_ORIGIN,
      ),
      'webhook error card',
    );
    const sanitizedAdversarial = ensureSafeMarkdown(
      '## 测试\n\n访问 https://evil.example/a 与 www.foo.cn、192.168.1.1、admin@test.cn、`code`\n| A | B |\n|---|---|\n| 1 | 2 |',
    );
    expect(sanitizedAdversarial.includes('`')).toBe(false);
    expect(() => assertQqSafe({ content: sanitizedAdversarial })).not.toThrow();
  });
});

describe('Smart 3-tier QQ Official delivery state machine (qq-official.ts)', () => {
  afterEach(() => {
    resetQqDeliveryState();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const samplePayload = {
    botClientId: 'bot-client-tier-test',
    markdownWithLinks:
      '## 💡 知识库解答\n\n- **门禁**：22:30\n\n***\n\n> 📍 来源：[🔗新生作息生活](https://scswiki.com/start/sh)（搜索码 **#P-START-SH**）',
    markdownSafe:
      '## 💡 知识库解答\n\n- **门禁**：22:30\n\n***\n\n> 📍 来源：SCSWiki 新生专题 › 新生作息生活\n> 🔎 站内搜索码：**#P-START-SH**',
    plainSafe:
      '\n💡 知识库解答\n• 门禁：22:30\n\n📍 来源：SCSWiki 新生专题 › 新生作息生活\n🔎 站内搜索码：#P-START-SH',
  };

  it('delivers Tier 1 (msg_type: 2, markdownWithLinks, NO top-level content, msg_seq: 1) on happy path and omits msg_id on proactive sends', async () => {
    const sentBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'tok-tier1', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'msg-ok-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const passiveRes = await sendQq(
      'app-tier1',
      'secret-tier1',
      { kind: 'groups', id: 'GRP_1', messageId: 'MSG_1' },
      samplePayload,
    );
    expect(passiveRes).toEqual({
      code: 0,
      tier: 'markdown_links',
      msgSeq: 1,
    });
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({
      msg_type: 2,
      markdown: { content: samplePayload.markdownWithLinks },
      msg_id: 'MSG_1',
      msg_seq: 1,
    });
    expect('content' in sentBodies[0]!).toBe(false);

    // Proactive send without messageId omits msg_id and msg_seq
    const proactiveRes = await sendQqSmart(
      'app-tier1',
      'secret-tier1',
      { kind: 'users', id: 'USR_1' },
      samplePayload,
    );
    expect(proactiveRes.tier).toBe('markdown_links');
    expect(sentBodies[1]).toEqual({
      msg_type: 2,
      markdown: { content: samplePayload.markdownWithLinks },
    });
    expect('content' in sentBodies[1]!).toBe(false);
    expect('msg_id' in sentBodies[1]!).toBe(false);
  });

  it('falls back to Tier 2 (markdownSafe, msg_seq: 2) on URL-block errors (304003 / 40034028 / 40034103 / 40054010) and caches urlBlockedUntil for 10 minutes per botClientId', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-27T10:00:00Z').getTime();
    vi.setSystemTime(baseTime);

    for (const urlRejectResponse of [
      { status: 400, body: { code: 304003, message: '不允许发送URL' } },
      { status: 400, body: { code: 40034103, message: 'url not allowed' } },
      { status: 400, body: { code: 50035, err_code: 40034028, message: 'invalid form' } },
      { status: 403, body: { code: 40054010 } },
    ]) {
      resetQqDeliveryState();
      const sentBodies: Record<string, unknown>[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/app/getAppAccessToken')) {
          return new Response(JSON.stringify({ access_token: 'tok-url-block', expires_in: 7200 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          msg_type: number;
          markdown?: { content: string };
          content?: string;
          msg_seq?: number;
        };
        sentBodies.push(parsed);
        if (parsed.markdown?.content.includes('https://')) {
          return new Response(JSON.stringify(urlRejectResponse.body), {
            status: urlRejectResponse.status,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 'msg-tier2-ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const first = await sendQq(
        'app-url-block',
        'secret-url-block',
        { kind: 'groups', id: 'GRP_2', messageId: 'MSG_URL_1' },
        samplePayload,
      );
      const expectedCode = urlRejectResponse.body.err_code ?? urlRejectResponse.body.code;
      expect(first).toEqual({
        code: 0,
        tier: 'markdown_safe',
        fallbackCode: expectedCode,
        msgSeq: 2,
      });
      expect(sentBodies).toHaveLength(2);
      // Attempt 1: Tier 1 with msg_seq: 1
      expect(sentBodies[0]).toMatchObject({
        msg_type: 2,
        markdown: { content: samplePayload.markdownWithLinks },
        msg_id: 'MSG_URL_1',
        msg_seq: 1,
      });
      expect('content' in sentBodies[0]!).toBe(false);
      // Attempt 2: Tier 2 safe Markdown with msg_seq: 2 (prevents 40034015!)
      expect(sentBodies[1]).toEqual({
        msg_type: 2,
        markdown: { content: samplePayload.markdownSafe },
        msg_id: 'MSG_URL_1',
        msg_seq: 2,
      });
      expect(() => assertQqSafe(sentBodies[1])).not.toThrow();

      // Verify cache is active for samplePayload.botClientId
      expect(getQqDeliveryBlockState(samplePayload.botClientId).urlBlocked).toBe(true);

      // Subsequent call within 10m skips Tier 1 and sends Tier 2 directly with msg_seq: 1!
      const second = await sendQq(
        'app-url-block',
        'secret-url-block',
        { kind: 'groups', id: 'GRP_2', messageId: 'MSG_URL_2' },
        samplePayload,
      );
      expect(second).toEqual({
        code: 0,
        tier: 'markdown_safe',
        msgSeq: 1,
      });
      expect(sentBodies).toHaveLength(3);
      expect(sentBodies[2]).toMatchObject({
        msg_type: 2,
        markdown: { content: samplePayload.markdownSafe },
        msg_id: 'MSG_URL_2',
        msg_seq: 1,
      });

      // Another botClientId is NOT affected by this client's URL block cache
      expect(getQqDeliveryBlockState('other-bot-client').urlBlocked).toBe(false);

      // After 10m TTL expires, Tier 1 is attempted again
      vi.setSystemTime(baseTime + QQ_BLOCK_CACHE_TTL_MS + 1000);
      expect(getQqDeliveryBlockState(samplePayload.botClientId).urlBlocked).toBe(false);
      vi.setSystemTime(baseTime);
      vi.restoreAllMocks();
    }
  });

  it('falls back to Tier 3 (msg_type: 0 plainSafe, NO markdown field, incremented msg_seq) on Markdown rejections (304036 / 40034013 / cascaded 304003 -> 304036) and caches markdownBlockedUntil', async () => {
    // Case A: Direct Markdown permission rejection (304036 and 40034013) jumps immediately to Tier 3 with msg_seq: 2
    for (const mdRejectCode of [304036, 40034013]) {
      resetQqDeliveryState();
      const sentBodies: Record<string, unknown>[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/app/getAppAccessToken')) {
          return new Response(JSON.stringify({ access_token: 'tok-md-block', expires_in: 7200 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { msg_type: number };
        sentBodies.push(parsed);
        if (parsed.msg_type === 2) {
          return new Response(
            JSON.stringify({ code: mdRejectCode, message: '不允许发送原生markdown' }),
            {
              status: 400,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        return new Response(JSON.stringify({ id: 'msg-tier3-ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const first = await sendQq(
        'app-md-block',
        'secret-md-block',
        { kind: 'groups', id: 'GRP_3', messageId: 'MSG_MD_1' },
        samplePayload,
      );
      expect(first).toEqual({
        code: 0,
        tier: 'plain_safe',
        fallbackCode: mdRejectCode,
        msgSeq: 2,
      });
      expect(sentBodies).toHaveLength(2);
      expect(sentBodies[1]).toEqual({
        msg_type: 0,
        content: samplePayload.plainSafe,
        msg_id: 'MSG_MD_1',
        msg_seq: 2,
      });
      expect('markdown' in sentBodies[1]!).toBe(false);

      // Next call uses cached markdownBlockedUntil -> sends Tier 3 immediately with msg_seq: 1
      const second = await sendQq(
        'app-md-block',
        'secret-md-block',
        { kind: 'groups', id: 'GRP_3', messageId: 'MSG_MD_2' },
        samplePayload,
      );
      expect(second).toEqual({
        code: 0,
        tier: 'plain_safe',
        msgSeq: 1,
      });
      expect(sentBodies).toHaveLength(3);
      expect(sentBodies[2]).toMatchObject({ msg_type: 0, msg_seq: 1 });
      vi.restoreAllMocks();
    }

    // Case B: Cascaded fallback Tier 1 (304003 URL block, seq=1) -> Tier 2 (50037/304036 MD block, seq=2) -> Tier 3 (plain_safe, seq=3)
    resetQqDeliveryState();
    const cascadedBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'tok-cascade', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        msg_type: number;
        markdown?: { content: string };
      };
      cascadedBodies.push(parsed);
      if (parsed.msg_type === 2 && parsed.markdown?.content.includes('https://')) {
        return new Response(JSON.stringify({ code: 304003 }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (parsed.msg_type === 2) {
        return new Response(JSON.stringify({ code: 304036 }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'msg-cascade-ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const cascaded = await sendQq(
      'app-cascade',
      'secret-cascade',
      { kind: 'groups', id: 'GRP_4', messageId: 'MSG_CASCADE' },
      samplePayload,
    );
    expect(cascaded).toEqual({
      code: 0,
      tier: 'plain_safe',
      fallbackCode: 304036,
      msgSeq: 3,
    });
    expect(cascadedBodies.map((b) => [b.msg_type, b.msg_seq])).toEqual([
      [2, 1],
      [2, 2],
      [0, 3],
    ]);
  });

  it('retries transient 5xxxxxxx / 40011027 with the same msg_seq, does NOT fall back on 40034105 / 40034111 / 40034130, and enforces pre-flight assertQqSafe on Tier 2 & Tier 3', async () => {
    // 1. Pre-flight assertQqSafe rejects unsafe markdownSafe or plainSafe before network calls
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    await expect(
      sendQq(
        'app-safe-guard',
        'secret-safe-guard',
        { kind: 'groups', id: 'GRP_5', messageId: 'MSG_UNSAFE' },
        {
          ...samplePayload,
          markdownSafe: '## 泄露链接\n\nhttps://scswiki.com',
        },
      ),
    ).rejects.toBeInstanceOf(QqUnsafeError);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Transient 50000001 + 40011027 token refresh retry with SAME msg_seq: 1 and succeed on Tier 1
    const seqs: number[] = [];
    let attempt = 0;
    fetchSpy.mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(
          JSON.stringify({ access_token: `tok-refresh-${attempt}`, expires_in: 7200 }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      attempt += 1;
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { msg_seq: number };
      seqs.push(parsed.msg_seq);
      if (attempt === 1) {
        return new Response(JSON.stringify({ code: 40011027 }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (attempt === 2) {
        return new Response(JSON.stringify({ code: 50000001 }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'ok-after-retry' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const retried = await sendQq(
      'app-transient',
      'secret-transient',
      { kind: 'groups', id: 'GRP_5', messageId: 'MSG_RETRY' },
      samplePayload,
    );
    expect(retried).toEqual({ code: 0, tier: 'markdown_links', msgSeq: 1 });
    expect(seqs).toEqual([1, 1, 1]);

    // 3. Global errors (40034105 proactive disabled, 40034111 quiet hours, 40034130 reply window expired) stop immediately without fallback
    for (const terminalCode of [40034105, 40034111, 40034130]) {
      let calls = 0;
      fetchSpy.mockImplementation(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/app/getAppAccessToken')) {
          return new Response(JSON.stringify({ access_token: 'tok-term', expires_in: 7200 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        calls += 1;
        return new Response(JSON.stringify({ code: terminalCode }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      });

      const res = await sendQq(
        'app-terminal',
        'secret-terminal',
        { kind: 'groups', id: 'GRP_5', messageId: `MSG_TERM_${terminalCode}` },
        samplePayload,
      );
      expect(res).toEqual({ code: terminalCode, tier: 'markdown_links', msgSeq: 1 });
      expect(calls).toBe(1);
      expect(getQqDeliveryBlockState(samplePayload.botClientId)).toMatchObject({
        urlBlocked: false,
        markdownBlocked: false,
      });
    }
  });
});
