import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { QqUnsafeError, assertQqSafe, botCommandRequestSchema } from '@scswiki/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAssistantChunksForPage,
  parseAssistantMarkdown,
} from '../../../../scripts/assistant-index';
import { createAssistantRuntime } from '../../../src/assistant/runtime';
import {
  BOT_ASK_BUDGET_MS,
  BOT_ASK_MAX_TOKENS,
  BOT_EMBED_TIMEOUT_MS,
  BOT_GENERATION_BUDGET_MS,
  ask,
  botNoBasisText,
  buildBotExtract,
} from '../../../src/bot/ask';
import { parseCommand, type Input } from '../../../src/bot/dispatcher';
import {
  ASK_TEXT_LIMIT,
  cleanQqPlainText,
  format,
  helpText,
  linkLine,
  location,
} from '../../../src/bot/format';
import { createContext } from '../../../src/context';
import { sendQq } from '../../../src/integrations/qq-official';
import { toRuntimeChunks, type ModelMessage } from '../../../src/rag';
import { testEnv } from '../../fixtures/app';

describe('QQ Bot slash command parser, sanitizer, layout, timeouts & assertQqSafe', () => {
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

      // 8. /bind <6位码> & alias (/绑定, plus C2C bare 绑定 <6位码> / bind <6位码>)
      ['/bind 7KX2QM', { command: 'bind', arg: '7KX2QM' }],
      ['/Bind 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['/BIND 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['  ／Ｂｉｎｄ　７ｋｘ２ｑｍ  ', { command: 'bind', arg: '7KX2QM' }],
      ['/绑定 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['绑定 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['bind 7kx2qm', { command: 'bind', arg: '7KX2QM' }],
      ['/bind', { command: 'help' }],
      ['/绑定', { command: 'help' }],
      ['绑定', { command: 'help' }],
      ['bind', { command: 'help' }],
      ['绑定 QQ 后有什么用', { command: 'ask', arg: '绑定 QQ 后有什么用' }],

      // 9. /unbind & alias (/解绑, plus bare 解绑 / unbind)
      ['/unbind', { command: 'unbind' }],
      ['/UNBIND', { command: 'unbind' }],
      ['／ｕｎｂｉｎｄ', { command: 'unbind' }],
      ['/解绑', { command: 'unbind' }],
      ['解绑', { command: 'unbind' }],
      ['unbind', { command: 'unbind' }],
    ];

    for (const [input, expected] of cases) {
      expect(parseCommand(input), `parseCommand(${JSON.stringify(input)})`).toEqual(expected);
    }
  });

  it('sanitizes KaTeX/LaTeX symbols, paired math delimiters, Markdown syntax & multi-line bullets without breaking currency', () => {
    // 1. Live sh.md curfew/power-off excerpt with $30$, $23:00$, $06:00\sim 08:30$, **bold**, and nested `- ` bullets
    const rawCurfewExcerpt = [
      '### 其他时间',
      '- 断电（熄灯）时间：**门禁时间往后推 $30$ 分钟，即冬季作息周一断电（熄灯）时间为 $23:00$。**',
      '- 热水供应时间：$06:00\\sim 08:30$、$12:00\\sim 14:00$、$16:00\\sim 23:30$。',
      '  * 早自习：周一至周五 $07:15\\sim 07:45$，固定教室点名。',
    ].join('\n');

    expect(cleanQqPlainText(rawCurfewExcerpt)).toBe(
      [
        '其他时间',
        '• 断电（熄灯）时间：门禁时间往后推 30 分钟，即冬季作息周一断电（熄灯）时间为 23:00。',
        '• 热水供应时间：06:00~08:30、12:00~14:00、16:00~23:30。',
        '• 早自习：周一至周五 07:15~07:45，固定教室点名。',
      ].join('\n'),
    );

    // 2. LaTeX command conversions inside and outside math mode
    const rawMath = [
      '$a \\approx b$，$2 \\times 3 \\div 6$，$x \\le 10$，$y \\leq 20$，$z \\ge 5$，$w \\geq 8$',
      '$p \\neq q$，$m \\ne n$，$\\pm 5\\%$，$A \\to B \\rightarrow C$，$O(\\cdot)$，$\\text{平均查找长度}$',
      '$$\\mathrm{ASL}_{\\text{unsuccessful}} = \\frac{1}{p}$$',
    ].join('\n');
    expect(cleanQqPlainText(rawMath)).toBe(
      [
        'a~b，2 × 3 ÷ 6，x ≤ 10，y ≤ 20，z ≥ 5，w ≥ 8',
        'p ≠ q，m ≠ n，±5%，A → B → C，O(·)，平均查找长度',
        'ASL_unsuccessful = 1/p',
      ].join('\n'),
    );

    // 3. Preserves single `$` currency and multi-currency lines without stripping text between `$`
    expect(cleanQqPlainText('报名费约 $100 左右')).toBe('报名费约 $100 左右');
    expect(cleanQqPlainText('A 套餐 $100，B 套餐 $200')).toBe('A 套餐 $100，B 套餐 $200');
    expect(cleanQqPlainText('A套餐$100，B套餐$200')).toBe('A套餐$100，B套餐$200');

    // 4. Residual Markdown links, inline code, blockquotes, and <think> tags
    const rawMd =
      '<think>思考过程</think>\n> 详情参见 [转专业指南](/services/transfer-major) 与 `deadlock.py`（https://scswiki.com/test）。';
    expect(cleanQqPlainText(rawMd)).toBe('详情参见 转专业指南 与 deadlock.py。');
  });

  it('formats crisp bubble layouts, 2-line › footers, 600-char ask clamp, and passes assertQqSafe across all commands', () => {
    expect(ASK_TEXT_LIMIT).toBe(600);
    const reqId = randomUUID();
    const expectedSafeHelp = [
      '📖 SCSWiki 助手指令',
      '• /docs 操作系统 — 检索课程资料',
      '• /events ICPC — 查询竞赛与活动',
      '• /guide 转专业 — 检索校园办事指南',
      '• /ask 门禁时间 — AI 知识库问答',
      '• /rank — 查看共建贡献榜（总榜：/rank all）',
      '• /me ｜ /bind 6位码 ｜ /unbind — 账号与积分',
    ].join('\n');
    expect(helpText).toBe(expectedSafeHelp);

    const stdHelp = format('help', 'standard', reqId, {
      text: helpText,
      link: '👉 https://scswiki.com',
    });
    expect(stdHelp.envelope.text).toBe(`${expectedSafeHelp}\n\n👉 https://scswiki.com`);

    const safeHelp = format('help', 'qq_official_safe', reqId, {
      text: helpText,
      link: '',
    });
    expect(safeHelp.envelope.text).toBe(expectedSafeHelp);
    expect(assertQqSafe(safeHelp.envelope)).toBe(safeHelp.body);

    // 2-line qq_official_safe footer with › breadcrumb separator
    const osLoc = location('/materials/computer-os', '计算机操作系统', 'https://scswiki.com');
    expect(linkLine(osLoc, true)).toBe('📍 来源：SCSWiki 资料库 › 操作系统\n🔎 站内搜索码：#M-OS');
    expect(linkLine(osLoc, false)).toBe('👉 https://scswiki.com/materials/computer-os');

    // A 320-char structured multi-line AI answer + footer MUST NOT be truncated (limit is 600, not 180!)
    const fullCurfewAnswer = [
      '💡 知识库解答',
      '西华师范大学宿舍门禁按冬夏作息区分：',
      '• 冬季作息（10月1日—4月30日）：周日至周四 06:00—22:30，周五至周六 06:00—23:00',
      '• 夏季作息（5月1日—9月30日）：周日至周四 06:00—23:00，周五至周六 06:00—23:30',
      '• 熄灯断电时间为当晚门禁时间顺延 30 分钟；晚归刷卡会自动记录并可能面临通报处分，请按时归寝。',
    ].join('\n');
    const shLoc = location('/start/sh', '新生作息生活', 'https://scswiki.com');
    const askReply = format('ask', 'qq_official_safe', randomUUID(), {
      text: fullCurfewAnswer,
      items: [{ title: '新生作息生活', ...shLoc }],
      link: linkLine(shLoc, true),
    });
    expect(askReply.envelope.meta.truncated).toBe(false);
    expect([...askReply.envelope.text].length).toBeGreaterThan(180);
    expect([...askReply.envelope.text].length).toBeLessThanOrEqual(600);
    expect(askReply.envelope.text).toContain('06:00—22:30');
    expect(askReply.envelope.text).toContain(
      '\n\n📍 来源：SCSWiki 新生专题 › 新生作息生活\n🔎 站内搜索码：#P-START-SH',
    );
    expect(assertQqSafe(askReply.envelope)).toBe(askReply.body);

    // Over-600-char ask response clamps cleanly at <= 600 code points
    const over600Answer =
      '💡 知识库解答\n' + '这是一段完整的知识点说明，包含详细的时间与流程要求。'.repeat(28);
    const clampedReply = format('ask', 'qq_official_safe', randomUUID(), {
      text: over600Answer,
      items: [{ title: '新生作息生活', ...shLoc }],
      link: linkLine(shLoc, true),
    });
    expect(clampedReply.envelope.meta.truncated).toBe(true);
    expect([...clampedReply.envelope.text].length).toBeLessThanOrEqual(600);
    expect(assertQqSafe(clampedReply.envelope)).toBe(clampedReply.body);

    // Verify all user-facing hint, empty-state & error messages pass assertQqSafe in qq_official_safe mode
    const safeHints: Array<{
      command: 'qq_binding' | 'bind' | 'unbind' | 'ask' | 'page_lookup';
      text: string;
    }> = [
      {
        command: 'ask',
        text: botNoBasisText,
      },
      {
        command: 'qq_binding',
        text: '👤 我的共建名片\n还没有绑定 SCSWiki 账号。\n• 登录站点后在「账号 › QQ 绑定」获取 6 位绑定码\n• 在此处发送：/bind 6位码',
      },
      {
        command: 'bind',
        text: '✅ 账号绑定成功\n• 已关联到「林同学」\n• 发送 /me 查看贡献与名片，发送 /unbind 可随时解除绑定。',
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
        text: '🔓 已解除绑定\n• 需要时可在站点「账号 › QQ 绑定」重新获取绑定码。',
      },
      {
        command: 'unbind',
        text: '🔓 账号解绑提示\n• 当前没有绑定的账号。如需关联，请登录站点进入「账号 › QQ 绑定」获取 6 位码后发送：/bind 6位码',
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

  it('uses 16000/15000/2500ms default RAG budgets, retrieves exact 22:30/23:00 curfew chunks for 门禁时间, and supports fast test deadline overrides', async () => {
    expect(BOT_ASK_BUDGET_MS).toBe(16_000);
    expect(BOT_GENERATION_BUDGET_MS).toBe(15_000);
    expect(BOT_EMBED_TIMEOUT_MS).toBe(2_500);
    expect(BOT_ASK_MAX_TOKENS).toBe(360);

    const defaultRuntime = await createAssistantRuntime({
      indexPath: resolve('nonexistent-test-index.json'),
    });
    expect(defaultRuntime.botTimeouts).toEqual({
      totalBudgetMs: 16_000,
      generationBudgetMs: 15_000,
      embedTimeoutMs: 2_500,
    });

    const shRaw = await readFile(resolve('docs/start/sh.md'), 'utf8');
    const shPage = parseAssistantMarkdown(shRaw, resolve('docs/start/sh.md'))!;
    const shChunks = toRuntimeChunks(
      buildAssistantChunksForPage(shPage).map((c) => ({ ...c, embedding: [0.5, 0.5, 0.5, 0.5] })),
    );

    // Fallback extract on sh.md strips LaTeX ($30$, $23:00$, $06:00\sim 08:30$) and uses 📄 header
    const fallbackExtract = buildBotExtract([shChunks[3]!]);
    expect(fallbackExtract).toContain('📄 站内原文摘录\n');
    expect(fallbackExtract).toContain('30 分钟');
    expect(fallbackExtract).toContain('06:00~08:30');
    expect(fallbackExtract).not.toContain('$');
    expect(fallbackExtract).not.toContain('\\sim');

    let capturedMessages: ModelMessage[] = [];
    const ctx = await createContext({
      env: testEnv(),
      assistantOptions: {
        indexPath: resolve('nonexistent-test-index.json'),
        embed: async () => [0.5, 0.5, 0.5, 0.5],
        completeStream: async (messages, onDelta) => {
          capturedMessages = messages;
          onDelta(
            '宿舍门禁按冬夏作息执行：\n- 冬季（10月1日—4月30日）：周日至周四 $06:00\\sim 22:30$，周五至周六 $06:00\\sim 23:00$\n- 夏季（5月1日—9月30日）：周日至周四 $06:00\\sim 23:00$，周五至周六 $06:00\\sim 23:30$',
          );
        },
      },
    });
    ctx.overlay.setBase(shChunks, null);

    try {
      const answered = await ask(ctx, '门禁时间', true, Date.now());
      expect(answered.degraded).toBe(false);
      const systemPrompt = capturedMessages.find((m) => m.role === 'system')?.content ?? '';
      expect(systemPrompt).toContain('按类别合并成 2—4 行紧凑展示，同类名称之间用顿号「、」分隔');
      expect(systemPrompt).toContain(
        '仅在每项都带有具体时间、条件或步骤说明时才每项一行（最多不超过 5 行）',
      );
      // Prompt context fed to qwen3-8b contains both winter (22:30 / 23:00) and summer (23:00 / 23:30) curfew sections!
      const userPrompt = capturedMessages.find((m) => m.role === 'user')?.content ?? '';
      expect(userPrompt).toContain('22:30');
      expect(userPrompt).toContain('23:00');
      expect(userPrompt).toContain('23:30');
      // LLM response is cleaned of LaTeX & `- ` bullets converted to `• ` with 💡 header
      expect(answered.text).toBe(
        [
          '💡 知识库解答',
          '宿舍门禁按冬夏作息执行：',
          '• 冬季（10月1日—4月30日）：周日至周四 06:00~22:30，周五至周六 06:00~23:00',
          '• 夏季（5月1日—9月30日）：周日至周四 06:00~23:00，周五至周六 06:00~23:30',
        ].join('\n'),
      );
      expect(answered.link).toBe(
        '📍 来源：SCSWiki 新生专题 › 新生作息生活\n🔎 站内搜索码：#P-START-SH',
      );

      // Optional budget override (`120 ms`) triggers fast deadline fallback instantaneously in unit tests
      const slowCtx = await createContext({
        env: testEnv(),
        assistantOptions: {
          indexPath: resolve('nonexistent-test-index.json'),
          embed: async () => [0.5, 0.5, 0.5, 0.5],
          completeStream: () => new Promise<void>(() => {}),
        },
      });
      slowCtx.overlay.setBase(shChunks, null);
      try {
        const t0 = performance.now();
        const degraded = await ask(slowCtx, '门禁时间', true, Date.now(), undefined, {
          totalBudgetMs: 140,
          generationBudgetMs: 100,
          embedTimeoutMs: 60,
        });
        expect(performance.now() - t0).toBeLessThan(500);
        expect(degraded.degraded).toBe(true);
        expect(degraded.text).toContain('📄 站内原文摘录\n');
        expect(degraded.text).not.toContain('$30$');
      } finally {
        slowCtx.redis.close();
        await slowCtx.db.close();
      }
    } finally {
      ctx.redis.close();
      await ctx.db.close();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates only human-visible { content } in sendQq, allows leading group newline, and allows 140+ char Tencent msg_id containing .ab', async () => {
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

    const groupContent = '\n' + helpText;
    const code = await sendQq(
      'app-unit-140',
      'secret-unit-140',
      { kind: 'groups', id: 'GROUP_OPENID_1', messageId: longMsgId },
      groupContent,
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
      content: groupContent,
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
