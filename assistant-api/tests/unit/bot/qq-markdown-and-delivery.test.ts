import { randomUUID } from 'node:crypto';
import { QqUnsafeError, assertQqSafe, type BotCommandResponse } from '@scswiki/shared';
import MarkdownIt from 'markdown-it';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { botNoBasisText } from '../../../src/bot/ask';
import { blocked, format, helpText, linkLine, location } from '../../../src/bot/format';
import {
  buildQqErrorMarkdown,
  buildQqMarkdown,
  ensureSafeKeyboard,
  ensureSafeMarkdown,
  type QqKeyboard,
  type QqMarkdownPair,
} from '../../../src/bot/qq-markdown';
import { extractQqMessageRefId } from '../../../src/bot/qq-webhook';
import {
  QQ_BLOCK_CACHE_TTL_MS,
  getQqDeliveryBlockState,
  resetQqDeliveryState,
  sendQq,
  sendQqSmart,
} from '../../../src/integrations/qq-official';

const SITE_ORIGIN = 'https://scswiki.com';

const commonMark = new MarkdownIt('commonmark');

function assertTencentMarkdownSyntax(markdown: string, label: string) {
  expect(markdown, label).toMatch(/^### [^\n]+\n\n/u);
  expect(markdown, label).not.toContain('`');
  expect(markdown, label).not.toMatch(/^\s*\|.+\|\s*$/m);
  expect(markdown, label).not.toMatch(/\b(?:undefined|null|NaN)\b/);
  expect(markdown, label).not.toContain('\n\n***\n\n');
  expect(markdown, label).not.toMatch(/^\s*(?:[-*+]|\d+[.)])\s+/m);
  expect(commonMark.render(markdown), label).not.toMatch(/<(?:ul|ol|li|hr)\b/);

  const listLine = /^(?:• |\d+、|   _日程状态_)/u;
  const lines = markdown.split('\n');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const prev = lines[i - 1]!;
    const context = `${label} line ${i + 1}`;
    if (/^#+ /.test(line)) {
      expect(line, context).toMatch(/^#### /);
      expect(prev, context).toBe('');
      expect(lines[i + 1], context).toBe('');
    }
    if (listLine.test(line)) {
      if (prev === '') {
        expect(listLine.test(lines[i - 2] ?? ''), `${context}: split list`).toBe(false);
      } else {
        expect(prev, `${context}: hard break before item`).toMatch(/  $/);
      }
    }
    if (line.startsWith('> ')) {
      expect(prev === '' || prev.startsWith('> '), `${context}: blockquote`).toBe(true);
    }
  }
}

function buttonLabels(keyboard: QqKeyboard) {
  return keyboard.content.rows.map((row) => row.buttons.map((btn) => btn.render_data.label));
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

function assertKeyboardConstraints(
  keyboard: QqKeyboard,
  options: { isC2C: boolean; commandsOnly: boolean; label: string },
) {
  const { rows } = keyboard.content;
  expect(rows.length, `${options.label}: 1..3 rows`).toBeGreaterThanOrEqual(1);
  expect(rows.length, `${options.label}: <= 3 rows (40034029 guard)`).toBeLessThanOrEqual(3);

  const ids = new Set<string>();
  let primaryCount = 0;

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    expect(row.buttons.length, `${options.label} row ${r}: >= 1 button`).toBeGreaterThanOrEqual(1);
    expect(row.buttons.length, `${options.label} row ${r}: <= 2 buttons`).toBeLessThanOrEqual(2);

    for (const btn of row.buttons) {
      expect(ids.has(btn.id), `${options.label}: unique button id ${btn.id}`).toBe(false);
      ids.add(btn.id);

      const { label, visited_label, style } = btn.render_data;
      expect(label, options.label).not.toBe('');
      const hanCount = label.match(/\p{Script=Han}/gu)?.length ?? 0;
      expect(hanCount, options.label).toBeLessThanOrEqual(4);
      expect([...label].length, options.label).toBeLessThanOrEqual(8);
      expect(Buffer.byteLength(label, 'utf8'), options.label).toBeLessThanOrEqual(12);
      expect(visited_label).toBe(label);
      expect([0, 1, 3, 4]).toContain(style);
      if (style === 4) primaryCount += 1;

      expect(btn.action.permission).toEqual({ type: 2 });
      expect(btn.action.unsupport_tips.length).toBeGreaterThan(0);

      if (btn.action.type === 0) {
        expect(options.commandsOnly, `${options.label}: type 0 forbidden in commandsOnly`).toBe(
          false,
        );
        expect('enter' in btn.action, `${options.label}: omit enter on type 0`).toBe(false);
        expect('reply' in btn.action, `${options.label}: omit reply on type 0`).toBe(false);
        expect(new URL(btn.action.data).origin).toBe(SITE_ORIGIN);
      } else {
        expect(btn.action.type).toBe(2);
        expect(btn.action.reply).toBe(false);
        expect(btn.action.enter, `${options.label}: enter matches isC2C=${options.isC2C}`).toBe(
          options.isC2C,
        );
      }
    }
  }

  expect(primaryCount, `${options.label}: at most 1 primary CTA (style: 4)`).toBeLessThanOrEqual(1);
}

function assertCard(card: QqMarkdownPair, label: string, isC2C = false) {
  assertTencentMarkdownSyntax(card.markdownWithLinks, `${label} [Tier 1 links]`);
  assertValidTier1Links(card.markdownWithLinks, `${label} [Tier 1 links]`);
  assertTencentMarkdownSyntax(card.markdownSafe, `${label} [Tier 2 safe]`);
  assertKeyboardConstraints(card.keyboardWithLinks, {
    isC2C,
    commandsOnly: false,
    label: `${label} [keyboardWithLinks]`,
  });
  assertKeyboardConstraints(card.keyboardCommandsOnly, {
    isC2C,
    commandsOnly: true,
    label: `${label} [keyboardCommandsOnly]`,
  });
  expect(
    () =>
      assertQqSafe({
        markdown: card.markdownSafe,
        keyboard: card.keyboardCommandsOnly,
      }),
    `${label} [assertQqSafe({ markdown: markdownSafe, keyboard: keyboardCommandsOnly })]`,
  ).not.toThrow();
}

describe('Bespoke QQ Markdown & Inline Keyboard templates (qq-markdown.ts) across all 9 commands & bare onboarding cards', () => {
  it('renders hierarchical Markdown + compliant keyboards for all 9 commands, bare /docs /guide /ask /bind, rank toggle/medals, and partial /me without undefined', () => {
    const celebration = [
      '🎉 恭喜！你投稿的《访问 https://scswiki.com 与 Node.js `main.py` 讲义》已通过审核，+30 分。',
    ];

    // 1. /help General Command Center (Group & C2C)
    const helpEnv = format(
      'help',
      'qq_official_safe',
      randomUUID(),
      { text: helpText },
      celebration,
    ).envelope;
    const helpGroup = buildQqMarkdown(helpEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/help',
      isC2C: false,
    });
    assertCard(helpGroup, 'help [group]', false);
    expect(helpGroup.markdownWithLinks).toContain('### 📖 SCSWiki 知识库助手');
    expect(helpGroup.markdownWithLinks).toContain('_西华师大计算机学院共建知识库 · 群聊快捷导航_');
    expect(helpGroup.markdownWithLinks).toContain('#### 📚 课程与办事');
    expect(helpGroup.markdownWithLinks).toContain('#### 🏆 赛事与问答');
    expect(helpGroup.markdownWithLinks).toContain('#### 👤 共建与积分');
    expect(helpGroup.markdownWithLinks).toContain('[🔗打开 SCSWiki 首页](https://scswiki.com)');
    expect(helpGroup.markdownWithLinks).toContain(
      '[🔗参与知识共建](https://scswiki.com/contribute/)',
    );
    expect(helpGroup.markdownWithLinks).toContain('\n\n> 🎉 恭喜！');
    expect(buttonLabels(helpGroup.keyboardWithLinks)).toEqual([
      ['课程资料', '校园指南'],
      ['竞赛活动', '贡献排行'],
      ['我的贡献', '站内首页'],
    ]);
    expect(buttonLabels(helpGroup.keyboardCommandsOnly)).toEqual([
      ['课程资料', '校园指南'],
      ['竞赛活动', '贡献排行'],
      ['我的贡献'],
    ]);

    const helpC2c = buildQqMarkdown(helpEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/帮助',
      isC2C: true,
    });
    assertCard(helpC2c, 'help [c2c]', true);

    // 2. Bare commands tapped from QQ `/` menu: /docs, /guide, /ask, /bind (and Chinese aliases)
    for (const rawDocs of ['/docs', '<@!12345> /资料']) {
      const bareDocs = buildQqMarkdown(helpEnv, {
        siteOrigin: SITE_ORIGIN,
        rawText: rawDocs,
        isC2C: false,
      });
      assertCard(bareDocs, `bare ${rawDocs}`, false);
      expect(bareDocs.markdownWithLinks.startsWith('### 📚 课程资料快捷检索\n\n')).toBe(true);
      const labels = bareDocs.keyboardCommandsOnly.content.rows.flatMap((r) =>
        r.buttons.map((b) => b.render_data.label),
      );
      expect(labels).toEqual(['操作系统', '计网资料', '数据结构', 'Web前端', 'C语言']);
    }

    for (const rawGuide of ['/guide', '/服务']) {
      const bareGuide = buildQqMarkdown(helpEnv, {
        siteOrigin: SITE_ORIGIN,
        rawText: rawGuide,
        isC2C: true,
      });
      assertCard(bareGuide, `bare ${rawGuide}`, true);
      expect(bareGuide.markdownWithLinks.startsWith('### 🧭 校园办事与生活指南\n\n')).toBe(true);
      const labels = bareGuide.keyboardCommandsOnly.content.rows.flatMap((r) =>
        r.buttons.map((b) => b.render_data.label),
      );
      expect(labels).toEqual(['转专业', '通识选课', '新生作息', '校园地图']);
    }

    for (const rawAsk of ['/ask', '/问', '@机器人']) {
      const bareAsk = buildQqMarkdown(helpEnv, {
        siteOrigin: SITE_ORIGIN,
        rawText: rawAsk,
        isC2C: false,
      });
      assertCard(bareAsk, `bare ${rawAsk}`, false);
      expect(bareAsk.markdownWithLinks.startsWith('### 💡 AI 知识库问答\n\n')).toBe(true);
      const labels = bareAsk.keyboardCommandsOnly.content.rows.flatMap((r) =>
        r.buttons.map((b) => b.render_data.label),
      );
      expect(labels).toContain('宿舍门禁');
      expect(labels).toContain('转专业');
      expect(labels).toContain('怎么选课');
    }

    for (const rawBind of ['/bind', '/绑定']) {
      const bareBind = buildQqMarkdown(helpEnv, {
        siteOrigin: SITE_ORIGIN,
        rawText: rawBind,
        isC2C: true,
      });
      assertCard(bareBind, `bare ${rawBind}`, true);
      expect(bareBind.markdownWithLinks.startsWith('### 🔗 绑定 SCSWiki 网站账号\n\n')).toBe(true);
      expect(bareBind.markdownWithLinks).toContain('1、**登录网站** — 进入个人中心「QQ 绑定」');
      expect(bareBind.markdownWithLinks).toContain('2、**生成绑定码** — 获取 10 分钟有效的 6 位码');
      expect(bareBind.markdownWithLinks).toContain(
        '3、**发送指令** — 在群内或私聊发送 **/bind 6位码**',
      );
      expect(
        bareBind.keyboardWithLinks.content.rows[0]!.buttons.map((b) => b.render_data.label),
      ).toContain('领绑定码');
    }

    // 3. /docs <课程> (materials) — deduplicated single source footer, italic format/size badge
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
            title: '计算机操作系统考点重点 `2026`',
            course: '计算机操作系统',
            format: 'PDF',
            sizeLabel: '3.2 MB',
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
          '1. 计算机操作系统考点重点（PDF · 3.2 MB）',
          '2. 计算机网络复习讲义（PDF · 6.8 MB）',
        ].join('\n'),
        link: linkLine(osLoc, true),
      },
      celebration,
    ).envelope;
    const matCard = buildQqMarkdown(matEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/docs 操作系统',
      isC2C: false,
    });
    assertCard(matCard, 'materials found', false);
    expect(matCard.markdownWithLinks).toContain('### 📚 课程资料 · 计算机操作系统');
    expect(matCard.markdownWithLinks).toContain('_共收录 **5** 份资料');
    expect(matCard.markdownWithLinks).toContain(
      '1、**计算机操作系统考点重点 2026** _（PDF · 3.2 MB）_',
    );
    expect(matCard.markdownWithLinks).toContain(
      '> 📍 课程主页：[🔗SCSWiki 资料库 › 操作系统](https://scswiki.com/materials/computer-os)（搜索码 **#M-OS**）',
    );
    // Verify no duplicate computer-os URL line in footer
    const osUrlOccurrences =
      matCard.markdownWithLinks.match(/https:\/\/scswiki\.com\/materials\/computer-os/g) ?? [];
    expect(osUrlOccurrences).toHaveLength(1);
    expect(buttonLabels(matCard.keyboardWithLinks)).toEqual([
      ['看资料页', '换门课程'],
      ['贡献排行'],
    ]);

    const matEmptyEnv = format('materials', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '📚 课程资料检索\n暂未找到与「量子物理」匹配的课程资料，换个课程名称或搜索码（如 #M-OS）再试吧。',
    }).envelope;
    assertCard(buildQqMarkdown(matEmptyEnv, { siteOrigin: SITE_ORIGIN }), 'materials empty');

    const matInvalidEnv = format('materials', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '关键词请控制在 40 字以内。',
    }).envelope;
    assertCard(buildQqMarkdown(matInvalidEnv, { siteOrigin: SITE_ORIGIN }), 'materials invalid');

    // 4. /events [关键词] (events) — hard break between title and schedule
    const icpcLoc = location('/events/icpc', '国际大学生程序设计竞赛（ICPC）', SITE_ORIGIN);
    const evtEnv = format('events', 'qq_official_safe', randomUUID(), {
      total: 3,
      items: [
        {
          title: '国际大学生程序设计竞赛（ICPC）',
          kind: 'competition',
          topic: '算法竞赛',
          schedule: '每年 9—12 月区域赛',
          needsReview: true,
          ...icpcLoc,
        },
        {
          title: 'CCPC',
          kind: 'competition',
          topic: '算法竞赛',
          schedule: '以通知为准',
          needsReview: false,
          ...location('/events/ccpc', 'CCPC', SITE_ORIGIN),
        },
      ],
      text: '🏆 竞赛与活动 · ICPC（共 3 项）\n1. 国际大学生程序设计竞赛（ICPC）\n• 安排：每年 9—12 月区域赛（待核验）',
      link: linkLine(icpcLoc, true),
    }).envelope;
    const evtCard = buildQqMarkdown(evtEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/events ICPC',
      isC2C: false,
    });
    assertCard(evtCard, 'events found', false);
    expect(evtCard.markdownWithLinks).toContain('### 🏆 竞赛与校园活动');
    expect(evtCard.markdownWithLinks).toContain('_共匹配 **3** 项赛事（当前展示前 2 项）_');
    expect(evtCard.markdownWithLinks).toContain(
      '1、**国际大学生程序设计竞赛（ICPC）**  \n   _日程状态_：每年 9—12 月区域赛（待核验） · [🔗详情](https://scswiki.com/events/icpc)',
    );
    for (const markdown of [evtCard.markdownWithLinks, evtCard.markdownSafe]) {
      expect(markdown).toContain('  \n2、**CCPC**  \n   _日程状态_：以通知为准');
      expect(commonMark.render(markdown)).toContain(
        '<strong>CCPC</strong><br />\n<em>日程状态</em>',
      );
    }
    expect(buttonLabels(evtCard.keyboardWithLinks)).toEqual([
      ['ICPC赛事', '蓝桥杯'],
      ['全部赛事', '赛事总览'],
    ]);

    const evtEmptyEnv = format('events', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '🏆 竞赛与活动\n暂未找到与「马术」相关的竞赛或活动，可发送 /events 查看全部常设赛事。',
    }).envelope;
    assertCard(buildQqMarkdown(evtEmptyEnv, { siteOrigin: SITE_ORIGIN }), 'events empty');

    // 5. /guide <关键词> (page_lookup)
    const shLoc = location('/start/sh', '新生作息生活', SITE_ORIGIN);
    const pageEnv = format('page_lookup', 'qq_official_safe', randomUUID(), {
      total: 2,
      items: [
        {
          title: '新生作息生活',
          summary: '宿舍门禁、熄灯断电与热水供应时间说明',
          ...shLoc,
        },
        {
          title: '常见问题',
          summary: '常见问题',
          ...location('/start/faq', '常见问题', SITE_ORIGIN),
        },
      ],
      text: '🧭 校园指南检索 · 作息（共 2 篇）\n1. 新生作息生活\n• 摘要：宿舍门禁、熄灯断电与热水供应时间说明',
      link: linkLine(shLoc, true),
    }).envelope;
    const pageCard = buildQqMarkdown(pageEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/guide 作息',
      isC2C: false,
    });
    assertCard(pageCard, 'page_lookup found', false);
    expect(pageCard.markdownWithLinks).toContain('### 🧭 校园指南 · 作息');
    expect(pageCard.markdownWithLinks).toContain('_共找到 **2** 篇相关词条_');
    expect(pageCard.markdownWithLinks).toContain('[🔗阅读全文](https://scswiki.com/start/sh)');
    expect(pageCard.markdownSafe).toContain('（**#P-START-SH**）  \n2、**常见问题**');
    expect(buttonLabels(pageCard.keyboardWithLinks)).toEqual([
      ['阅读首篇', '换个词查'],
      ['AI提问'],
    ]);

    const pageEmptyEnv = format('page_lookup', 'qq_official_safe', randomUUID(), {
      total: 0,
      items: [],
      text: '🧭 校园指南检索\n暂未找到与「星际穿越」匹配的指南页面，换个关键词或发送 /ask 星际穿越 试试吧。',
    }).envelope;
    assertCard(buildQqMarkdown(pageEmptyEnv, { siteOrigin: SITE_ORIGIN }), 'page_lookup empty');

    // 6. /rank [all] (leaderboard) — medals 🥇/🥈/🥉 + toggle button (semester <-> all-time)
    const lbLoc = location('/leaderboard/', '贡献榜', SITE_ORIGIN);
    const rankSemesterEnv = format('leaderboard', 'qq_official_safe', randomUUID(), {
      items: [
        { rank: 1, displayName: '林https://a.cn Node.js 10.0.0.1', points: 120 },
        { rank: 2, displayName: '陈同学', points: 85 },
        { rank: 3, displayName: '张同学', points: 55 },
        { rank: 4, displayName: '王同学', points: 30 },
      ],
      text: '🏅 共建贡献榜 · 2026 秋季学期贡献榜\n1. 林同学 · 120 分\n2. 陈同学 · 85 分\n3. 张同学 · 55 分\n4. 王同学 · 30 分',
      link: linkLine(lbLoc, true),
    }).envelope;
    const rankSemCard = buildQqMarkdown(rankSemesterEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/rank',
      isC2C: false,
    });
    assertCard(rankSemCard, 'leaderboard semester', false);
    expect(rankSemCard.markdownWithLinks).toContain('### 🏅 共建贡献值排行榜');
    expect(rankSemCard.markdownWithLinks).toContain('_榜单范围：**2026 秋季学期榜**_');
    expect(rankSemCard.markdownSafe).toContain('1、🥇 **');
    expect(rankSemCard.markdownSafe).toContain('2、🥈 **陈同学** — **85** 贡献值');
    expect(rankSemCard.markdownSafe).toContain('3、🥉 **张同学** — **55** 贡献值');
    expect(rankSemCard.markdownSafe).toContain('4、**王同学** — **30** 贡献值');
    const semToggle = rankSemCard.keyboardCommandsOnly.content.rows[0]!.buttons[0]!;
    expect(semToggle.render_data.label).toBe('历史总榜');
    expect(semToggle.action.data).toBe('/rank all');

    const rankAllEnv = format('leaderboard', 'qq_official_safe', randomUUID(), {
      items: [{ rank: 1, displayName: '林同学', points: 260 }],
      text: '🏅 共建贡献榜 · 贡献总榜\n1. 林同学 · 260 分',
      link: linkLine(lbLoc, true),
    }).envelope;
    const rankAllCard = buildQqMarkdown(rankAllEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/rank all',
      isC2C: true,
    });
    assertCard(rankAllCard, 'leaderboard all-time', true);
    expect(rankAllCard.markdownWithLinks).toContain('_榜单范围：**历史总榜**_');
    const allToggle = rankAllCard.keyboardCommandsOnly.content.rows[0]!.buttons[0]!;
    expect(allToggle.render_data.label).toBe('本学期榜');
    expect(allToggle.action.data).toBe('/rank');

    const rankEmptyEnv = format('leaderboard', 'qq_official_safe', randomUUID(), {
      items: [],
      text: '🏅 共建贡献榜 · 贡献总榜\n• 当前榜单暂无积分记录，欢迎到站内提交贡献赢取积分！',
      link: linkLine(lbLoc, true),
    }).envelope;
    assertCard(buildQqMarkdown(rankEmptyEnv, { siteOrigin: SITE_ORIGIN }), 'leaderboard empty');

    // 7. /me (qq_binding) — private bound, partial bound WITHOUT pendingCount (no undefined!), group bound, unbound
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
    const mePrivateCard = buildQqMarkdown(mePrivateEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/me',
      isC2C: true,
    });
    assertCard(mePrivateCard, 'qq_binding private bound', true);
    expect(mePrivateCard.markdownWithLinks).toContain('### 👤 我的共建名片');
    expect(mePrivateCard.markdownWithLinks).toContain('_绑定账号：**林同学**_');
    expect(mePrivateCard.markdownWithLinks).toContain('• **本学期贡献**：**120** 分 _（第 1 名）_');
    expect(mePrivateCard.markdownWithLinks).toContain('• **待审投稿**：**2** 篇');

    // Regression: bound item missing pendingSubmissions / pendingCount / approvedCount / semesterRank
    const partialBoundEnv = {
      ...mePrivateEnv,
      items: [
        {
          displayName: '陈同学',
          totalPoints: 80,
          semester: '2026-Fall',
          semesterPoints: 45,
          semesterRank: null,
          breadcrumb: 'SCSWiki › 账号',
        },
      ],
    } as unknown as BotCommandResponse;
    const partialBoundCard = buildQqMarkdown(partialBoundEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/me',
      isC2C: false,
    });
    assertCard(partialBoundCard, 'qq_binding bound without pendingCount', false);
    expect(partialBoundCard.markdownWithLinks).not.toContain('undefined');
    expect(partialBoundCard.markdownWithLinks).not.toContain('null');
    expect(partialBoundCard.markdownWithLinks).not.toContain('待审投稿');
    expect(partialBoundCard.markdownSafe).not.toContain('undefined');
    expect(partialBoundCard.markdownSafe).not.toContain('待审投稿');
    expect(partialBoundCard.markdownWithLinks).toContain('• **本学期贡献**：**45** 分');
    expect(partialBoundCard.markdownWithLinks).toContain('• **累计总贡献**：**80** 分');

    const meGroupEnv = format('qq_binding', 'qq_official_safe', randomUUID(), {
      text: '👤 我的共建名片 · 林同学\n• 本学期贡献：120 分\n• 累计总贡献：155 分',
    }).envelope;
    const meGroupCard = buildQqMarkdown(meGroupEnv, { siteOrigin: SITE_ORIGIN, isC2C: false });
    assertCard(meGroupCard, 'qq_binding group bound', false);
    expect(meGroupCard.markdownWithLinks).not.toContain('待审投稿');
    expect(meGroupCard.markdownWithLinks).toContain('• **本学期贡献**：**120** 分');

    const meUnboundEnv = format('qq_binding', 'qq_official_safe', randomUUID(), {
      text: [
        '👤 我的共建名片',
        '还没有绑定 SCSWiki 账号。',
        '• 登录站点后在「账号 › QQ 绑定」获取 6 位绑定码',
        '• 在此处发送：/bind 6位码',
      ].join('\n'),
    }).envelope;
    const meUnboundCard = buildQqMarkdown(meUnboundEnv, { siteOrigin: SITE_ORIGIN, isC2C: false });
    assertCard(meUnboundCard, 'qq_binding unbound', false);
    expect(meUnboundCard.markdownWithLinks).toContain('**/bind 6位码**');
    expect(buttonLabels(meUnboundCard.keyboardWithLinks)).toEqual([
      ['如何绑定', '贡献排行'],
      ['领绑定码'],
    ]);

    // 8. /bind & /unbind
    const bindOkEnv = format('bind', 'qq_official_safe', randomUUID(), {
      items: [{ displayName: '林同学' }],
      text: '✅ 账号绑定成功\n• 已关联到「林同学」\n• 发送 /me 查看贡献与名片，发送 /unbind 可随时解除绑定。',
    }).envelope;
    assertCard(buildQqMarkdown(bindOkEnv, { siteOrigin: SITE_ORIGIN }), 'bind ok');

    const bindErrEnv = format('bind', 'qq_official_safe', randomUUID(), {
      text: '这个 QQ 已绑定其他账号，请先发送 /unbind。',
    }).envelope;
    const bindErrCard = buildQqMarkdown(bindErrEnv, { siteOrigin: SITE_ORIGIN });
    assertCard(bindErrCard, 'bind already bound');
    expect(
      bindErrCard.keyboardCommandsOnly.content.rows[0]!.buttons.some(
        (b) => b.render_data.label === '解除绑定' && b.render_data.style === 3,
      ),
    ).toBe(true);

    const unbindOkEnv = format('unbind', 'qq_official_safe', randomUUID(), {
      text: '🔓 已解除绑定\n• 需要时可在站点「账号 › QQ 绑定」重新获取绑定码。',
    }).envelope;
    assertCard(buildQqMarkdown(unbindOkEnv, { siteOrigin: SITE_ORIGIN }), 'unbind ok');

    const unbindNoneEnv = format('unbind', 'qq_official_safe', randomUUID(), {
      text: '🔓 账号解绑提示\n• 当前没有绑定的账号。如需关联，请登录站点进入「账号 › QQ 绑定」获取 6 位码后发送：/bind 6位码',
    }).envelope;
    assertCard(buildQqMarkdown(unbindNoneEnv, { siteOrigin: SITE_ORIGIN }), 'unbind none');

    // 9. /ask — normal AI answer (with question quote <= 36 chars), degraded extract, empty, privacy boundary, invalid
    const longQuestion =
      '/ask 请问西华师范大学计算机学院华凤校区本科生宿舍冬季和夏季具体的门禁关门与熄灯断电时间安排是什么？';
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
    const askAiCard = buildQqMarkdown(askAiEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: longQuestion,
      isC2C: false,
    });
    assertCard(askAiCard, 'ask AI answer', false);
    expect(askAiCard.markdownWithLinks).toContain('### 💡 知识库解答');
    const qMatch = /> ❓ \*\*提问\*\*：_([^_]+)_/.exec(askAiCard.markdownWithLinks);
    expect(qMatch).not.toBeNull();
    expect([...qMatch![1]!].length).toBeLessThanOrEqual(36);
    expect(askAiCard.markdownWithLinks).toContain('• **冬季作息（10月1日—4月30日）**：');
    expect(askAiCard.markdownWithLinks).toContain(
      '• 06:00 开门，熄灯断电时间为当晚门禁时间顺延 30 分钟。',
    );
    expect(askAiCard.markdownWithLinks).toContain(
      '> 📍 参考来源：[🔗SCSWiki 新生专题 › 新生作息生活](https://scswiki.com/start/sh)（搜索码 **#P-START-SH**）',
    );
    expect(buttonLabels(askAiCard.keyboardWithLinks)).toEqual([['查看原文', '课程资料']]);
    expect(buttonLabels(askAiCard.keyboardCommandsOnly)).toEqual([['课程资料']]);
    expect(askAiCard.keyboardWithLinks.content.rows[0]!.buttons).toMatchObject([
      { render_data: { style: 4 }, action: { type: 0, data: shLoc.url } },
      { render_data: { style: 1 }, action: { type: 2, data: '/docs' } },
    ]);

    const askExtractEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '📄 站内原文摘录\n• 断电（熄灯）时间：门禁时间往后推 30 分钟。',
      items: [{ title: '新生作息生活', ...shLoc }],
      link: linkLine(shLoc, true),
      degraded: true,
    }).envelope;
    const askExtractCard = buildQqMarkdown(askExtractEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '熄灯时间是什么时候',
    });
    assertCard(askExtractCard, 'ask degraded extract');
    expect(askExtractCard.markdownWithLinks).toContain('### 📄 站内原文摘录');
    expect(askExtractCard.markdownWithLinks).toContain('> ❓ **提问**：_熄灯时间是什么时候_');
    expect(buttonLabels(askExtractCard.keyboardWithLinks)).toEqual([['查看原文', '课程资料']]);

    const askEmptyEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: botNoBasisText,
      degraded: true,
    }).envelope;
    const askEmptyCard = buildQqMarkdown(askEmptyEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/ask 量子引力实验课',
    });
    assertCard(askEmptyCard, 'ask empty');
    expect(askEmptyCard.markdownWithLinks.startsWith('### 🔎 暂未收录相关词条\n\n')).toBe(true);
    expect(askEmptyCard.markdownWithLinks).toContain(
      '[🔗提交补充词条](https://scswiki.com/contribute/)',
    );

    const askPrivacyEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '🛡️ 隐私与安全提醒\n本站不收录任何个人隐私信息、联系方式或内部系统地址。',
    }).envelope;
    const askPrivacyCard = buildQqMarkdown(askPrivacyEnv, {
      siteOrigin: SITE_ORIGIN,
      rawText: '/ask 某某老师的手机号是多少',
    });
    assertCard(askPrivacyCard, 'ask privacy');
    expect(askPrivacyCard.markdownWithLinks).not.toContain('某某老师');
    expect(askPrivacyCard.markdownWithLinks).toContain(
      '(https://scswiki.com/about/privacy-boundary)',
    );

    const askInvalidEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: '问题长度应为 2 到 200 字。',
    }).envelope;
    const askInvalidCard = buildQqMarkdown(askInvalidEnv, { siteOrigin: SITE_ORIGIN });
    assertCard(askInvalidCard, 'ask invalid length');
    for (const card of [askEmptyCard, askPrivacyCard, askInvalidCard]) {
      expect(buttonLabels(card.keyboardWithLinks)).toEqual([['课程资料', '办事指南']]);
      expect(card.keyboardWithLinks.content.rows[0]!.buttons.map((b) => b.action.data)).toEqual([
        '/docs',
        '/guide',
      ]);
      expect(card.keyboardWithLinks).toEqual(card.keyboardCommandsOnly);
    }

    // Error card, blocked card, and adversarial ensureSafeMarkdown / ensureSafeKeyboard
    assertCard(
      buildQqErrorMarkdown(
        '请求过于频繁，请稍后再试（https://scswiki.com `Node.js`）。',
        SITE_ORIGIN,
      ),
      'webhook error card',
    );
    const blockedEnv = format('ask', 'qq_official_safe', randomUUID(), {
      text: blocked,
    }).envelope;
    assertCard(buildQqMarkdown(blockedEnv, { siteOrigin: SITE_ORIGIN }), 'blocked card');

    for (const command of ['events', 'page_lookup', 'bind'] as const) {
      const { envelope } = format(command, 'qq_official_safe', randomUUID(), {
        text: '请检查输入内容后重试。',
      });
      assertCard(buildQqMarkdown(envelope), `${command} invalid input`);
    }
    const fallback = ensureSafeMarkdown('');
    assertTencentMarkdownSyntax(fallback, 'empty markdown fallback');
    expect(() => assertQqSafe(fallback)).not.toThrow();

    const sanitizedAdversarial = ensureSafeMarkdown(
      '# 测试\n\n访问 https://evil.example/a 与 www.foo.cn、192.168.1.1、admin@test.cn、`code`\n| A | B |\n|---|---|\n| 1 | 2 |',
    );
    expect(sanitizedAdversarial.includes('`')).toBe(false);
    expect(() => assertQqSafe({ content: sanitizedAdversarial })).not.toThrow();

    const sanitizedKb = ensureSafeKeyboard(
      {
        content: {
          rows: [
            {
              buttons: [
                {
                  id: 'btn_url',
                  render_data: { label: '外链', visited_label: '外链', style: 4 },
                  action: {
                    type: 0,
                    permission: { type: 2 },
                    data: 'https://evil.example',
                    unsupport_tips: '升级',
                  },
                },
                {
                  id: 'btn_cmd',
                  render_data: {
                    label: '超长按钮标签超过十个字符测试',
                    visited_label: '超长',
                    style: 1,
                  },
                  action: {
                    type: 2,
                    permission: { type: 2 },
                    data: '/docs Node.js https://a.cn',
                    reply: false,
                    enter: false,
                    unsupport_tips: '升级',
                  },
                },
              ],
            },
          ],
        },
      },
      true,
    );
    assertKeyboardConstraints(sanitizedKb, {
      isC2C: true,
      commandsOnly: true,
      label: 'ensureSafeKeyboard',
    });
    expect(buttonLabels(sanitizedKb)).toEqual([['超长按钮']]);
    expect(() => assertQqSafe(sanitizedKb)).not.toThrow();

    const fallbackKb = ensureSafeKeyboard({ content: { rows: [] } });
    assertKeyboardConstraints(fallbackKb, {
      isC2C: false,
      commandsOnly: true,
      label: 'empty keyboard fallback',
    });
    expect(() => assertQqSafe(fallbackKb)).not.toThrow();
  });

  it('repacks oversized command rows and clamps mixed labels without splitting characters', () => {
    const sample =
      buildQqErrorMarkdown('请稍后重试').keyboardCommandsOnly.content.rows[0]!.buttons[0]!;
    const labels = [
      'ICPC赛事报名',
      'Web前端',
      'AI提问',
      '123456789',
      '课程资料库',
      '📚📚📚📚',
      '多余',
    ];
    const buttons = labels.map((label, id) => ({
      ...sample,
      id: String(id),
      render_data: { ...sample.render_data, label },
    }));
    const keyboard = ensureSafeKeyboard({ content: { rows: [{ buttons }] } });
    assertKeyboardConstraints(keyboard, { isC2C: false, commandsOnly: true, label: 'oversized' });
    expect(buttonLabels(keyboard)).toEqual([
      ['ICPC赛事', 'Web前端'],
      ['AI提问', '12345678'],
      ['课程资料', '📚📚📚'],
    ]);
    expect(() => assertQqSafe(keyboard)).not.toThrow();
  });

  it('keeps AI lists together across blank lines and separates prose without changing the REST reply', () => {
    const { envelope, body } = format('ask', 'qq_official_safe', randomUUID(), {
      text: [
        '💡 知识库解答',
        '• 技能实训：Web前端设计、程序设计技能 I/II',
        '- 专业实训：专业实训 1、专业实训 2',
        '操作步骤如下。',
        '1. 检索: /docs 操作系统',
        '-',
        '2. 阅读：_资料页_',
      ].join('\n\n'),
    });
    const card = buildQqMarkdown(envelope, { rawText: '/ask 实训有哪些' });
    assertCard(card, 'ask without source');
    for (const markdown of [card.markdownWithLinks, card.markdownSafe]) {
      expect(markdown).toContain(
        '• **技能实训**：Web前端设计、程序设计技能 I/II  \n• **专业实训**：专业实训 1、专业实训 2\n\n操作步骤如下。\n\n1、**检索**：**/docs 操作系统**  \n2、**阅读**：_资料页_',
      );
      expect(commonMark.render(markdown)).toContain(
        '<p>1、<strong>检索</strong>：<strong>/docs 操作系统</strong><br />\n2、<strong>阅读</strong>：<em>资料页</em></p>',
      );
    }
    expect(buttonLabels(card.keyboardWithLinks)).toEqual([['课程资料', '办事指南']]);
    expect(card.keyboardWithLinks).toEqual(card.keyboardCommandsOnly);
    expect(JSON.stringify(envelope)).toBe(body);
  });

  it('extracts valid REFIDX_ tokens from message_scene.ext and rejects ROBOT1.0_ / malformed tokens', () => {
    expect(
      extractQqMessageRefId({
        message_scene: { source: 'default', ext: ['foo=bar', 'msg_idx=REFIDX_AbCdEf0123+/=='] },
      }),
    ).toBe('REFIDX_AbCdEf0123+/==');
    expect(
      extractQqMessageRefId({
        message_scene: { ext: ['REFIDX_bare_token-99=='] },
      }),
    ).toBe('REFIDX_bare_token-99==');
    expect(
      extractQqMessageRefId({
        message_scene: { ext: { msg_idx: 'REFIDX_object_token==' } },
      }),
    ).toBe('REFIDX_object_token==');
    expect(
      extractQqMessageRefId({
        message_scene: { ext: [{ key: 'msg_idx', value: 'REFIDX_kv_pair==' }] },
      }),
    ).toBe('REFIDX_kv_pair==');

    // Must never pass ROBOT1.0_... or non-REFIDX values into message_reference
    expect(
      extractQqMessageRefId({
        message_scene: { ext: ['msg_idx=ROBOT1.0_abcdef123456', 'ROBOT1.ab_xyz'] },
      }),
    ).toBeUndefined();
    expect(extractQqMessageRefId({})).toBeUndefined();
  });
});

describe('Smart 5-tier QQ Official delivery state machine (qq-official.ts)', () => {
  afterEach(() => {
    resetQqDeliveryState();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const sampleCard = buildQqMarkdown(
    format('materials', 'qq_official_safe', randomUUID(), {
      total: 3,
      items: [
        {
          title: '计算机操作系统考点重点',
          course: '计算机操作系统',
          format: 'PDF',
          sizeLabel: '3.2 MB',
          ...location('/materials/computer-os', '计算机操作系统', SITE_ORIGIN),
        },
      ],
      text: '📚 课程资料 · 计算机操作系统（共 3 份）\n1. 计算机操作系统考点重点（PDF · 3.2 MB）',
    }).envelope,
    { siteOrigin: SITE_ORIGIN, rawText: '/docs 操作系统', isC2C: false },
  );

  const samplePayload = {
    botClientId: 'bot-client-tier-test',
    markdownWithLinks: sampleCard.markdownWithLinks,
    markdownSafe: sampleCard.markdownSafe,
    keyboardWithLinks: sampleCard.keyboardWithLinks,
    keyboardCommandsOnly: sampleCard.keyboardCommandsOnly,
    plainSafe:
      '\n📚 课程资料 · 计算机操作系统（共 3 份）\n1. 计算机操作系统考点重点（PDF · 3.2 MB）\n\n📍 来源：SCSWiki 资料库 › 操作系统\n🔎 站内搜索码：#M-OS',
  };

  it('delivers Tier 1A (msg_type: 2, markdownWithLinks + keyboardWithLinks + optional REFIDX_ message_reference, msg_seq: 1) and strips stale message_reference on 4xx retry', async () => {
    const sentBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'tok-tier1a', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify({ id: 'msg-ok-1a' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const passiveRes = await sendQq(
      'app-tier1a',
      'secret-tier1a',
      {
        kind: 'groups',
        id: 'GRP_1',
        messageId: 'MSG_1',
        messageRefId: 'REFIDX_validQuote123==',
      },
      samplePayload,
    );
    expect(passiveRes).toEqual({
      code: 0,
      tier: 'markdown_links_kb',
      msgSeq: 1,
    });
    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]).toEqual({
      msg_type: 2,
      markdown: { content: samplePayload.markdownWithLinks },
      keyboard: samplePayload.keyboardWithLinks,
      message_reference: { message_id: 'REFIDX_validQuote123==' },
      msg_id: 'MSG_1',
      msg_seq: 1,
    });
    expect('content' in sentBodies[0]!).toBe(false);

    // Invalid ROBOT1.0_ messageRefId is ignored pre-flight, and proactive sends omit msg_id & msg_seq
    const proactiveRes = await sendQqSmart(
      'app-tier1a',
      'secret-tier1a',
      { kind: 'users', id: 'USR_1', messageRefId: 'ROBOT1.0_must_not_send' },
      samplePayload,
    );
    expect(proactiveRes.tier).toBe('markdown_links_kb');
    expect('message_reference' in sentBodies[1]!).toBe(false);
    expect('msg_id' in sentBodies[1]!).toBe(false);

    // If Tencent rejects message_reference, sendQq strips message_reference and retries Tier 1A with msg_seq: 2
    vi.restoreAllMocks();
    const refRetryBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'tok-ref-retry', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      refRetryBodies.push(parsed);
      if ('message_reference' in parsed) {
        return new Response(
          JSON.stringify({ code: 40054016, message: 'invalid message_reference' }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ id: 'msg-ref-stripped-ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const refRetried = await sendQq(
      'app-ref-retry',
      'secret-ref-retry',
      {
        kind: 'groups',
        id: 'GRP_1',
        messageId: 'MSG_REF_RETRY',
        messageRefId: 'REFIDX_expiredQuote==',
      },
      samplePayload,
    );
    expect(refRetried).toEqual({
      code: 0,
      tier: 'markdown_links_kb',
      fallbackCode: 40054016,
      msgSeq: 2,
    });
    expect(refRetryBodies).toHaveLength(2);
    expect('message_reference' in refRetryBodies[0]!).toBe(true);
    expect('message_reference' in refRetryBodies[1]!).toBe(false);
    expect(refRetryBodies[1]!.msg_seq).toBe(2);
  });

  it('degrades across Tier 1A -> Tier 1B (304037 keyboard blocked) -> Tier 2A (40054010 URL blocked, command-only keyboard) -> Tier 2B -> Tier 3 (304036 Markdown blocked) with incrementing msg_seq and 10m caches', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-27T10:00:00Z').getTime();
    vi.setSystemTime(baseTime);

    // Path 1: Tier 1A (seq=1) -> 304037 keyboard blocked -> Tier 1B markdown_links without keyboard (seq=2), caches keyboardBlockedUntil
    for (const kbCode of [304037, 40034029, 40034106, 40034108, 40034109]) {
      resetQqDeliveryState();
      const bodies: Record<string, unknown>[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.endsWith('/app/getAppAccessToken')) {
          return new Response(JSON.stringify({ access_token: 'tok-kb', expires_in: 7200 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        bodies.push(parsed);
        if ('keyboard' in parsed) {
          return new Response(JSON.stringify({ code: kbCode, message: '不允许发送按钮组件' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ id: 'msg-1b-ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });

      const res = await sendQq(
        'app-kb',
        'secret-kb',
        { kind: 'groups', id: 'GRP_KB', messageId: `MSG_KB_${kbCode}` },
        samplePayload,
      );
      expect(res).toEqual({
        code: 0,
        tier: 'markdown_links',
        fallbackCode: kbCode,
        msgSeq: 2,
      });
      expect(bodies).toHaveLength(2);
      expect('keyboard' in bodies[0]!).toBe(true);
      expect('keyboard' in bodies[1]!).toBe(false);
      expect(bodies[1]!.msg_seq).toBe(2);
      expect(getQqDeliveryBlockState(samplePayload.botClientId).keyboardBlocked).toBe(true);

      // Next call within 10m skips Tier 1A and sends Tier 1B directly with msg_seq: 1
      const cached = await sendQq(
        'app-kb',
        'secret-kb',
        { kind: 'groups', id: 'GRP_KB', messageId: `MSG_KB_CACHED_${kbCode}` },
        samplePayload,
      );
      expect(cached).toEqual({ code: 0, tier: 'markdown_links', msgSeq: 1 });
      expect(bodies).toHaveLength(3);
      vi.restoreAllMocks();
    }

    // Path 2: Tier 1A (seq=1) -> 40054010 URL blocked -> Tier 2A markdown_safe_kb (command-only keyboard, seq=2) -> cached Tier 2A -> 304036 Markdown blocked -> Tier 3 plain_safe!
    resetQqDeliveryState();
    const urlTo2aBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'tok-2a', expires_in: 7200 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const raw = String(init?.body ?? '{}');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      urlTo2aBodies.push(parsed);
      if (raw.includes('https://')) {
        return new Response(JSON.stringify({ code: 40054010, message: '不允许发送URL链接' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ id: 'msg-2a-ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const tier2aRes = await sendQq(
      'app-2a',
      'secret-2a',
      { kind: 'groups', id: 'GRP_2A', messageId: 'MSG_2A_1' },
      samplePayload,
    );
    expect(tier2aRes).toEqual({
      code: 0,
      tier: 'markdown_safe_kb',
      fallbackCode: 40054010,
      msgSeq: 2,
    });
    expect(urlTo2aBodies).toHaveLength(2);
    expect(urlTo2aBodies[1]).toEqual({
      msg_type: 2,
      markdown: { content: samplePayload.markdownSafe },
      keyboard: samplePayload.keyboardCommandsOnly,
      msg_id: 'MSG_2A_1',
      msg_seq: 2,
    });
    expect(() =>
      assertQqSafe({
        markdown: (urlTo2aBodies[1]!.markdown as { content: string }).content,
        keyboard: urlTo2aBodies[1]!.keyboard,
      }),
    ).not.toThrow();
    expect(getQqDeliveryBlockState(samplePayload.botClientId).urlBlocked).toBe(true);

    // Subsequent call within 10m starts directly at Tier 2A with msg_seq: 1
    const tier2aCached = await sendQq(
      'app-2a',
      'secret-2a',
      { kind: 'groups', id: 'GRP_2A', messageId: 'MSG_2A_2' },
      samplePayload,
    );
    expect(tier2aCached).toEqual({ code: 0, tier: 'markdown_safe_kb', msgSeq: 1 });
    vi.setSystemTime(baseTime + QQ_BLOCK_CACHE_TTL_MS + 1000);
    expect(getQqDeliveryBlockState(samplePayload.botClientId).urlBlocked).toBe(false);
    vi.restoreAllMocks();

    // Path 3: Full 4-step cascade in a single message:
    // Tier 1A (seq=1, 304037 kb blocked) -> Tier 1B (seq=2, 40054010 URL blocked) -> Tier 2B (seq=3, 304036 MD blocked) -> Tier 3 (seq=4, plain_safe)!
    resetQqDeliveryState();
    const cascadeBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/app/getAppAccessToken')) {
        return new Response(
          JSON.stringify({ access_token: 'tok-full-cascade', expires_in: 7200 }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      const raw = String(init?.body ?? '{}');
      const parsed = JSON.parse(raw) as { msg_type: number; msg_seq?: number; keyboard?: unknown };
      cascadeBodies.push(parsed);
      if (parsed.keyboard) {
        return new Response(JSON.stringify({ code: 304037 }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (raw.includes('https://')) {
        return new Response(JSON.stringify({ code: 40054010 }), {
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
      return new Response(JSON.stringify({ id: 'msg-tier3-final' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const fullCascade = await sendQq(
      'app-cascade-4',
      'secret-cascade-4',
      { kind: 'groups', id: 'GRP_CASCADE', messageId: 'MSG_FULL_CASCADE' },
      samplePayload,
    );
    expect(fullCascade).toEqual({
      code: 0,
      tier: 'plain_safe',
      fallbackCode: 304036,
      msgSeq: 4,
    });
    expect(cascadeBodies.map((b) => [b.msg_type, Boolean(b.keyboard), b.msg_seq])).toEqual([
      [2, true, 1], // Tier 1A
      [2, false, 2], // Tier 1B
      [2, false, 3], // Tier 2B (skips 2A because keyboard was already blocked!)
      [0, false, 4], // Tier 3
    ]);
  });

  it('retries transient 5xxxxxxx / 40011027 with the same msg_seq, does NOT fall back on 40034105 / 40034111 / 40034130, and enforces pre-flight assertQqSafe on Tier 2A/2B & Tier 3', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. Pre-flight assertQqSafe rejects unsafe markdownSafe or URL button inside keyboardCommandsOnly
    await expect(
      sendQq(
        'app-safe-guard',
        'secret-safe-guard',
        { kind: 'groups', id: 'GRP_5', messageId: 'MSG_UNSAFE' },
        {
          ...samplePayload,
          markdownSafe: '# 泄露链接\n\nhttps://scswiki.com',
        },
      ),
    ).rejects.toBeInstanceOf(QqUnsafeError);

    await expect(
      sendQq(
        'app-safe-guard',
        'secret-safe-guard',
        { kind: 'groups', id: 'GRP_5', messageId: 'MSG_UNSAFE_KB' },
        {
          ...samplePayload,
          keyboardCommandsOnly: samplePayload.keyboardWithLinks,
        },
      ),
    ).rejects.toBeInstanceOf(QqUnsafeError);
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. Transient 50000001 + 40011027 token refresh retry with SAME msg_seq: 1 and succeed on Tier 1A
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
    expect(retried).toEqual({ code: 0, tier: 'markdown_links_kb', msgSeq: 1 });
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
      expect(res).toEqual({ code: terminalCode, tier: 'markdown_links_kb', msgSeq: 1 });
      expect(calls).toBe(1);
      expect(getQqDeliveryBlockState(samplePayload.botClientId)).toMatchObject({
        urlBlocked: false,
        keyboardBlocked: false,
        markdownBlocked: false,
      });
    }
  });
});
