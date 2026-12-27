import {
  QqUnsafeError,
  assertQqSafe,
  quickCodeOf,
  resolveQuickCode,
  toQqSafeText,
  type BotCommandResponse,
} from '@scswiki/shared';
import type {
  QqButtonStyle,
  QqKeyboard,
  QqKeyboardButton,
  QqKeyboardRow,
} from '../integrations/qq-official';
import { blocked } from './format';

export type { QqButtonStyle, QqKeyboard, QqKeyboardButton, QqKeyboardRow };

export type QqMarkdownPair = {
  markdownWithLinks: string;
  markdownSafe: string;
  keyboardWithLinks: QqKeyboard;
  keyboardCommandsOnly: QqKeyboard;
};

export type BuildQqMarkdownOptions = {
  siteOrigin?: string;
  rawText?: string;
  isC2C?: boolean;
};

const DEFAULT_SITE_ORIGIN = 'https://scswiki.com';
const UNSUPPORT_TIPS = '请升级最新版QQ体验';
const MAX_BUTTON_ROWS = 3;
const MAX_BUTTONS_PER_ROW = 3;

const tableSeparatorPattern = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const horizontalRulePattern = /^\s*(?:---+|\*\*\*+|___+)\s*$/;

type ButtonSpec =
  | { kind: 'cmd'; label: string; data: string; style?: QqButtonStyle }
  | { kind: 'url'; label: string; url: string; style?: QqButtonStyle };

function normalizeSiteOrigin(siteOrigin?: string): string {
  const raw = siteOrigin?.trim() || DEFAULT_SITE_ORIGIN;
  return new URL('/', raw).origin;
}

function buildSiteUrl(path: string, siteOrigin: string): string {
  const origin = normalizeSiteOrigin(siteOrigin);
  if (path === '/' || path === '') return origin;
  return new URL(path, origin).href.replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function stripBackticksAndTables(raw: string): string {
  if (!raw) return '';
  const noFences = raw
    .replace(/\r\n?/g, '\n')
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`+/g, '');

  const lines: string[] = [];
  for (const line of noFences.split('\n')) {
    if (tableSeparatorPattern.test(line)) continue;
    if (/^\s*\|.+\|\s*$/.test(line)) {
      const cells = line
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      lines.push(cells.join(' · '));
    } else {
      lines.push(line);
    }
  }
  return lines.join('\n');
}

function cleanInline(raw: unknown, safe: boolean): string {
  if (typeof raw !== 'string' || !raw) return '';
  const base = stripBackticksAndTables(raw).replace(/\s+/g, ' ').trim();
  return safe ? toQqSafeText(base).trim() : base;
}

function prettyBreadcrumb(raw: unknown, safe: boolean): string {
  if (typeof raw !== 'string' || !raw) return '';
  return cleanInline(raw.replace(/\s*(?:->|→)\s*/g, ' › '), safe);
}

function escapeLinkLabel(label: string): string {
  return stripBackticksAndTables(label)
    .replace(/\s+/g, ' ')
    .replace(/\[/g, '「')
    .replace(/\]/g, '」')
    .trim();
}

export function mdLink(label: string, url: string): string {
  return `[🔗${escapeLinkLabel(label)}](${url})`;
}

function clampButtonLabel(rawLabel: string, safe: boolean): string {
  const cleaned = cleanInline(rawLabel, safe);
  let out = '';
  let count = 0;
  for (const ch of cleaned) {
    const next = out + ch;
    if (count + 1 > 10 || Buffer.byteLength(next, 'utf8') > 18) break;
    out = next;
    count += 1;
  }
  return out || '快捷操作';
}

function packRows(specs: readonly ButtonSpec[]): ButtonSpec[][] {
  if (specs.length === 0) return [];
  const capped = specs.slice(0, MAX_BUTTON_ROWS * MAX_BUTTONS_PER_ROW);
  if (capped.length <= 3) return [capped];
  if (capped.length === 4) return [capped.slice(0, 2), capped.slice(2, 4)];
  const rows: ButtonSpec[][] = [];
  for (let i = 0; i < capped.length && rows.length < MAX_BUTTON_ROWS; i += MAX_BUTTONS_PER_ROW) {
    rows.push(capped.slice(i, i + MAX_BUTTONS_PER_ROW));
  }
  return rows;
}

function buildKeyboardFromRows(
  specRows: readonly (readonly ButtonSpec[])[],
  isC2C: boolean,
  safeCommandsOnly: boolean,
): QqKeyboard {
  const flatFiltered: ButtonSpec[] = [];
  let primarySeen = false;

  for (const row of specRows) {
    for (const spec of row) {
      if (safeCommandsOnly && spec.kind !== 'cmd') continue;
      if (spec.style === 4) {
        if (primarySeen) {
          flatFiltered.push({ ...spec, style: 1 });
        } else {
          primarySeen = true;
          flatFiltered.push(spec);
        }
      } else {
        flatFiltered.push(spec);
      }
    }
  }

  // Preserve caller's explicit row grouping when valid (1..3 rows, 1..3 buttons each); otherwise pack balanced rows
  let effectiveRows: readonly (readonly ButtonSpec[])[];
  if (!safeCommandsOnly) {
    const nonEmpty = specRows.filter((r) => r.length > 0);
    const validExplicit =
      nonEmpty.length >= 1 &&
      nonEmpty.length <= MAX_BUTTON_ROWS &&
      nonEmpty.every((r) => r.length >= 1 && r.length <= MAX_BUTTONS_PER_ROW);
    effectiveRows = validExplicit ? nonEmpty : packRows(flatFiltered);
  } else {
    const filteredExplicit = specRows
      .map((r) => r.filter((s) => s.kind === 'cmd'))
      .filter((r) => r.length > 0);
    const validFiltered =
      filteredExplicit.length >= 1 &&
      filteredExplicit.length <= MAX_BUTTON_ROWS &&
      filteredExplicit.every((r) => r.length >= 1 && r.length <= MAX_BUTTONS_PER_ROW) &&
      !(filteredExplicit.length >= 2 && filteredExplicit.every((r) => r.length === 1));
    effectiveRows = validFiltered ? filteredExplicit : packRows(flatFiltered);
  }

  let seqId = 1;
  let usedPrimary = false;
  const rows: QqKeyboardRow[] = effectiveRows.slice(0, MAX_BUTTON_ROWS).map((rowSpecs) => ({
    buttons: rowSpecs.slice(0, MAX_BUTTONS_PER_ROW).map((spec): QqKeyboardButton => {
      const id = `btn_${seqId++}`;
      const label = clampButtonLabel(spec.label, safeCommandsOnly || spec.kind === 'cmd');
      let style: QqButtonStyle = spec.style ?? 1;
      if (style === 4) {
        if (usedPrimary) style = 1;
        else usedPrimary = true;
      }
      if (spec.kind === 'url') {
        return {
          id,
          render_data: {
            label,
            visited_label: label,
            style,
          },
          action: {
            type: 0,
            permission: { type: 2 },
            data: spec.url,
            unsupport_tips: UNSUPPORT_TIPS,
          },
        };
      }
      const cmdData = toQqSafeText(spec.data).trim() || '/help';
      return {
        id,
        render_data: {
          label,
          visited_label: label,
          style,
        },
        action: {
          type: 2,
          permission: { type: 2 },
          data: cmdData,
          reply: false,
          enter: isC2C,
          unsupport_tips: UNSUPPORT_TIPS,
        },
      };
    }),
  }));

  return { content: { rows } };
}

function buildKeyboardPair(
  specRows: readonly (readonly ButtonSpec[])[],
  isC2C: boolean,
): { keyboardWithLinks: QqKeyboard; keyboardCommandsOnly: QqKeyboard } {
  const keyboardWithLinks = buildKeyboardFromRows(specRows, isC2C, false);
  const keyboardCommandsOnly = ensureSafeKeyboard(
    buildKeyboardFromRows(specRows, isC2C, true),
    isC2C,
  );
  return { keyboardWithLinks, keyboardCommandsOnly };
}

export function ensureSafeKeyboard(keyboard: QqKeyboard, isC2C = false): QqKeyboard {
  const fallbackSpecs: ButtonSpec[][] = [
    [
      { kind: 'cmd', label: '查看指令', data: '/help', style: 1 },
      { kind: 'cmd', label: '课程资料', data: '/docs', style: 0 },
    ],
  ];
  const onlyCommands: QqKeyboardRow[] = keyboard.content.rows
    .slice(0, MAX_BUTTON_ROWS)
    .map((row) => ({
      buttons: row.buttons
        .filter((btn) => btn.action.type === 2)
        .slice(0, MAX_BUTTONS_PER_ROW)
        .map((btn) => {
          const label = clampButtonLabel(btn.render_data.label, true);
          return {
            id: toQqSafeText(btn.id).trim() || 'btn_1',
            render_data: {
              label,
              visited_label: label,
              style: btn.render_data.style,
            },
            action: {
              type: 2 as const,
              permission: { type: 2 as const },
              data: toQqSafeText(btn.action.data).trim() || '/help',
              reply: false,
              enter: isC2C,
              unsupport_tips: UNSUPPORT_TIPS,
            },
          };
        }),
    }))
    .filter((row) => row.buttons.length > 0);

  const candidate: QqKeyboard =
    onlyCommands.length > 0
      ? { content: { rows: onlyCommands } }
      : buildKeyboardFromRows(fallbackSpecs, isC2C, true);

  try {
    assertQqSafe(candidate);
    return candidate;
  } catch {
    return buildKeyboardFromRows(fallbackSpecs, isC2C, true);
  }
}

function resolvePlaceUrl(
  item: { url?: string; searchCode?: string },
  siteOrigin: string,
  fallbackPath = '/',
): string {
  if (typeof item.url === 'string' && /^https?:\/\//i.test(item.url)) {
    return item.url.replace(/\(/g, '%28').replace(/\)/g, '%29');
  }
  if (item.searchCode) {
    const entry = resolveQuickCode(item.searchCode);
    if (entry) return buildSiteUrl(entry.path, siteOrigin);
    const eventSlug = /^#E-([A-Z0-9-]+)$/i.exec(item.searchCode.trim())?.[1];
    if (eventSlug) return buildSiteUrl(`/events/${eventSlug.toLowerCase()}`, siteOrigin);
  }
  return buildSiteUrl(fallbackPath, siteOrigin);
}

function boldCommandsAndCodes(input: string): string {
  return input
    .replace(/(?<!\*)(#[MEP]-[A-Z0-9-]+)(?!\*)/gi, '**$1**')
    .replace(
      /(?<![A-Za-z0-9:/.*])(\/(?:docs|materials|course|events|event|guide|service|find|search|ask|q|rank|top|leaderboard|me|points|profile|bind|unbind|help|资料|活动|赛事|服务|找|问|排行|榜|我的贡献|我的|绑定|解绑|帮助)(?: (?:all|总榜|6位码|操作系统|ICPC|转专业条件|转专业|门禁时间))?)(?!\*)/gi,
      '**$1**',
    );
}

function formatKeyValueLine(raw: string): string {
  const text = boldCommandsAndCodes(raw.trim());
  // Full-width colon `Key：Value` or half-width colon followed by space `Key: Value` (never matching `06:00`)
  const match = /^([^：:\n]{1,28})(?:：\s*|:\s+)(.+)$/u.exec(text);
  if (!match) return text;
  const rawKey = match[1]!.trim();
  const value = match[2]!.trim();
  if (!rawKey || !value || /^\d+$/.test(rawKey)) return text;
  const unwrappedKey = rawKey.replace(/^\*\*(.+)\*\*$/u, '$1').trim();
  return `**${unwrappedKey}**：${value}`;
}

function renderBodyBlocks(rawBody: string, safe: boolean): string[] {
  const cleaned = stripBackticksAndTables(rawBody);
  const blocks: string[] = [];
  let list: { kind: 'ul' | 'ol'; lines: string[] } | null = null;

  const flush = () => {
    if (list && list.lines.length > 0) {
      blocks.push(list.lines.join('\n'));
    }
    list = null;
  };

  for (const rawLine of cleaned.split('\n')) {
    const line = (safe ? toQqSafeText(rawLine) : rawLine).replace(/[ \t]+/g, ' ').trim();
    if (!line || horizontalRulePattern.test(line)) {
      flush();
      continue;
    }

    const strippedLine = line.replace(/^(?:>\s*)+/, '').replace(/^#{1,6}\s+/, '');
    const bulletMatch = /^(?:[•·▪▸]\s*|[-*+]\s+)(.+)$/u.exec(strippedLine);
    if (bulletMatch) {
      if (list?.kind !== 'ul') {
        flush();
        list = { kind: 'ul', lines: [] };
      }
      list.lines.push(`- ${formatKeyValueLine(bulletMatch[1]!)}`);
      continue;
    }

    const orderedMatch = /^(\d+)\.\s+(.+)$/u.exec(strippedLine);
    if (orderedMatch) {
      if (list?.kind !== 'ol') {
        flush();
        list = { kind: 'ol', lines: [] };
      }
      list.lines.push(`${orderedMatch[1]!}. ${formatKeyValueLine(orderedMatch[2]!)}`);
      continue;
    }

    flush();
    blocks.push(boldCommandsAndCodes(strippedLine));
  }

  flush();
  return blocks;
}

function extractCoreBody(envelope: BotCommandResponse): string {
  let body = envelope.text;
  if (envelope.meta.notices.length > 0) {
    const suffix = '\n\n' + envelope.meta.notices.join('\n');
    if (body.endsWith(suffix)) {
      body = body.slice(0, -suffix.length);
    }
  }
  body = body.replace(/\n\n(?:📍 来源：[\s\S]*|👉 [^\n]+)$/u, '');
  return body.trim();
}

function renderNoticesQuote(notices: readonly string[], safe: boolean): string {
  if (!notices.length) return '';
  return notices
    .map((notice) => `> ${cleanInline(notice, safe)}`)
    .filter((line) => line.length > 2)
    .join('\n');
}

function renderConciseSourceFooter(
  label: string,
  place: { breadcrumb?: string; searchCode?: string; url?: string; title?: string },
  siteOrigin: string,
  safe: boolean,
  fallbackPath = '/',
): string {
  const crumb = prettyBreadcrumb(place.breadcrumb || place.title || '', safe);
  const code = cleanInline(place.searchCode || '', safe);
  if (!safe) {
    const url = resolvePlaceUrl(place, siteOrigin, fallbackPath);
    const codePart = code ? `（搜索码 **${code}**）` : '';
    return `> 📍 ${label}：${mdLink(crumb || '打开 SCSWiki 页面', url)}${codePart}`;
  }
  const codePart = code ? `（搜索码 **${code}**）` : '';
  if (crumb || codePart) {
    return `> 📍 ${label}：${crumb || 'SCSWiki 知识库'}${codePart}`;
  }
  return '> 💡 提示：发送 **/help** 查看全部快捷指令';
}

function assembleCard(
  blocks: readonly string[],
  footerQuote: string,
  noticesQuote: string,
): string {
  const parts = [...blocks.filter(Boolean)];
  if (footerQuote) {
    parts.push('***', footerQuote);
  }
  if (noticesQuote) {
    parts.push(noticesQuote);
  }
  return parts.join('\n\n').trim();
}

export function ensureSafeMarkdown(markdown: string): string {
  const candidate = stripBackticksAndTables(markdown).trim();
  if (!candidate) return `# 📢 内容展示提示\n\n${blocked}`;
  try {
    assertQqSafe({ text: candidate });
    return candidate;
  } catch (error) {
    if (!(error instanceof QqUnsafeError)) throw error;
    try {
      const sanitized = toQqSafeText(candidate).trim();
      assertQqSafe({ text: sanitized });
      return sanitized;
    } catch {
      return `# 📢 内容展示提示\n\n${blocked}`;
    }
  }
}

function finalizeCard(
  blocksLinks: string[],
  footerLinks: string,
  blocksSafe: string[],
  footerSafe: string,
  notices: readonly string[],
  buttonRows: readonly (readonly ButtonSpec[])[],
  isC2C: boolean,
): QqMarkdownPair {
  const noticesLinks = renderNoticesQuote(notices, false);
  const noticesSafe = renderNoticesQuote(notices, true);
  const markdownWithLinks = stripBackticksAndTables(
    assembleCard(blocksLinks, footerLinks, noticesLinks),
  ).trim();
  const markdownSafe = ensureSafeMarkdown(assembleCard(blocksSafe, footerSafe, noticesSafe));
  const { keyboardWithLinks, keyboardCommandsOnly } = buildKeyboardPair(buttonRows, isC2C);
  assertQqSafe({ markdown: markdownSafe, keyboard: keyboardCommandsOnly });
  return {
    markdownWithLinks,
    markdownSafe,
    keyboardWithLinks,
    keyboardCommandsOnly,
  };
}

function normalizeRawInput(rawText?: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/^\s*<@!?\w+>\s*/, '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ');
}

type BareCommandKind = 'docs' | 'guide' | 'ask' | 'bind' | 'help';

function detectBareCommandKind(rawText?: string): BareCommandKind {
  const normalized = normalizeRawInput(rawText);
  if (!normalized) return 'help';
  if (/^\/(?:docs|materials|course|资料)$/iu.test(normalized)) return 'docs';
  if (/^\/(?:guide|service|find|search|服务|找)$/iu.test(normalized)) return 'guide';
  if (/^(?:\/(?:ask|q|问)|@机器人)$/iu.test(normalized)) return 'ask';
  if (/^\/(?:bind|绑定)$/iu.test(normalized)) return 'bind';
  return 'help';
}

function extractAskQuestionQuote(rawText: string | undefined, safe: boolean): string {
  const normalized = normalizeRawInput(rawText);
  if (!normalized) return '';
  const stripped = normalized.replace(/^(?:\/(?:ask|q|问)|@机器人)\s+/iu, '').trim();
  if (!stripped || stripped.startsWith('/')) return '';
  const cleaned = cleanInline(stripped, safe)
    .replace(/[*_~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const points = [...cleaned];
  const clipped = points.length > 36 ? points.slice(0, 35).join('') + '…' : cleaned;
  return `> ❓ **提问**：_${clipped}_`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function buildQqErrorMarkdown(
  message: string,
  siteOriginOrOptions: string | BuildQqMarkdownOptions = DEFAULT_SITE_ORIGIN,
): QqMarkdownPair {
  const opts: BuildQqMarkdownOptions =
    typeof siteOriginOrOptions === 'string'
      ? { siteOrigin: siteOriginOrOptions }
      : siteOriginOrOptions;
  const siteOrigin = normalizeSiteOrigin(opts.siteOrigin);
  const isC2C = Boolean(opts.isC2C);
  const rootUrl = buildSiteUrl('/', siteOrigin);
  const cleanLinks = boldCommandsAndCodes(cleanInline(message, false));
  const cleanSafe = boldCommandsAndCodes(cleanInline(message, true));
  const buttons: ButtonSpec[][] = [
    [
      { kind: 'cmd', label: '查看指令', data: '/help', style: 1 },
      { kind: 'cmd', label: '课程资料', data: '/docs', style: 0 },
      { kind: 'url', label: '打开知识库', url: rootUrl, style: 4 },
    ],
  ];
  return finalizeCard(
    ['# ⚠️ 服务提示', cleanLinks],
    `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`,
    ['# ⚠️ 服务提示', cleanSafe],
    '> 💡 提示：发送 **/help** 查看可用指令与查询示例',
    [],
    buttons,
    isC2C,
  );
}

export function buildQqMarkdown(
  envelope: BotCommandResponse,
  options: BuildQqMarkdownOptions = {},
): QqMarkdownPair {
  const siteOrigin = normalizeSiteOrigin(options.siteOrigin);
  const isC2C = Boolean(options.isC2C);
  const rootUrl = buildSiteUrl('/', siteOrigin);
  const leaderboardUrl = buildSiteUrl('/leaderboard/', siteOrigin);
  const accountUrl = buildSiteUrl('/account/', siteOrigin);
  const contributeUrl = buildSiteUrl('/contribute/', siteOrigin);
  const materialsIndexUrl = buildSiteUrl('/materials/', siteOrigin);
  const eventsIndexUrl = buildSiteUrl('/events/', siteOrigin);
  const servicesIndexUrl = buildSiteUrl('/services/', siteOrigin);
  const faqUrl = buildSiteUrl('/start/faq', siteOrigin);
  const notices = envelope.meta.notices;
  const coreBody = extractCoreBody(envelope);

  if (coreBody === blocked) {
    return finalizeCard(
      ['# 📢 内容展示提示', blocked],
      `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`,
      ['# 📢 内容展示提示', blocked],
      '> 💡 提示：发送 **/help** 查看全部指令',
      notices,
      [
        [
          { kind: 'cmd', label: '查看指令', data: '/help', style: 1 },
          { kind: 'cmd', label: '课程资料', data: '/docs', style: 0 },
          { kind: 'url', label: '打开知识库', url: rootUrl, style: 4 },
        ],
      ],
      isC2C,
    );
  }

  switch (envelope.command) {
    case 'help': {
      const bareKind = detectBareCommandKind(options.rawText);

      if (bareKind === 'docs') {
        const blocks = [
          '# 📚 课程资料快捷检索',
          '_点击下方热门课程按钮，或输入 **/docs 课程名** 查询：_',
          [
            '- **专业核心课**：支持查询 **操作系统**、**计算机网络**、**数据结构** 等历年资料',
            '- **编程与开发**：支持查询 **C语言**、**Web前端**、**数据库** 等讲义与实验包',
            '- **搜索码直达**：可直接发送如 **#M-OS**、**#M-CN** 的站内搜索码',
          ].join('\n'),
        ];
        const buttons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '操作系统', data: '/docs 操作系统', style: 1 },
            { kind: 'cmd', label: '计算机网络', data: '/docs 计算机网络', style: 1 },
            { kind: 'cmd', label: '数据结构', data: '/docs 数据结构', style: 1 },
          ],
          [
            { kind: 'cmd', label: 'Web前端', data: '/docs Web前端', style: 1 },
            { kind: 'cmd', label: 'C语言', data: '/docs C语言', style: 1 },
            { kind: 'url', label: '全部资料库', url: materialsIndexUrl, style: 4 },
          ],
        ];
        return finalizeCard(
          blocks,
          `> 📂 资料总览：${mdLink('浏览全部课程资料', materialsIndexUrl)} ｜ ${mdLink('上传资料赢积分', buildSiteUrl('/contribute/material', siteOrigin))}`,
          blocks,
          '> 🔎 站内搜索码：在网站搜索 **#M-OS** 或 **#P-MATERIALS** 可浏览全部课程资料',
          notices,
          buttons,
          isC2C,
        );
      }

      if (bareKind === 'guide') {
        const blocks = [
          '# 🧭 校园办事与生活指南',
          '_点击下方高频指南按钮，或输入 **/guide 关键词** 查询：_',
          [
            '- **学业与教务**：快速查询 **转专业**、**选课**、**奖助学金**、**保研** 等政策流程',
            '- **校园与生活**：快速查询 **作息**、**地图**、**校园网**、**缴费** 等实用指南',
            '- **搜索码直达**：可直接发送如 **#P-START-SH**、**#P-SERVICES-TRANSFER-MAJOR**',
          ].join('\n'),
        ];
        const buttons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '本科转专业', data: '/guide 转专业', style: 1 },
            { kind: 'cmd', label: '通识选课', data: '/guide 选课', style: 1 },
          ],
          [
            { kind: 'cmd', label: '新生作息', data: '/guide 作息', style: 1 },
            { kind: 'cmd', label: '校园地图', data: '/guide 地图', style: 1 },
            { kind: 'url', label: '办事指南页', url: servicesIndexUrl, style: 4 },
          ],
        ];
        return finalizeCard(
          blocks,
          `> 🌐 指南导航：${mdLink('浏览办事指南总览', servicesIndexUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
          blocks,
          '> 💡 提示：也可直接发送 **/ask 你的问题** 获取 AI 知识库解答',
          notices,
          buttons,
          isC2C,
        );
      }

      if (bareKind === 'ask') {
        const blocks = [
          '# 💡 AI 知识库问答',
          '_直接 @机器人 提问，或点击下方常见问题一键试问：_',
          [
            '- **提问方式**：发送 **/ask 问题**，或在群聊中直接 **@机器人 提问**',
            '- **有据可查**：严格依据 SCSWiki 站内词条与办事指南作答并附出处',
            '- **推荐字数**：单次提问请保持在 **2—200 字** 以内，关键词越明确越精准',
          ].join('\n'),
        ];
        const buttons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '宿舍门禁', data: '/ask 宿舍门禁与熄灯时间', style: 1 },
            { kind: 'cmd', label: '转专业条件', data: '/ask 转专业需要什么条件', style: 1 },
            { kind: 'cmd', label: '怎么选课', data: '/ask 通识课怎么选', style: 1 },
          ],
          [
            { kind: 'cmd', label: '查课程资料', data: '/docs', style: 0 },
            { kind: 'cmd', label: '查办事指南', data: '/guide', style: 0 },
            { kind: 'url', label: '常见问题页', url: faqUrl, style: 4 },
          ],
        ];
        return finalizeCard(
          blocks,
          `> 🌐 常见问答：${mdLink('浏览新生常见问题', faqUrl)} ｜ ${mdLink('参与补充问答', buildSiteUrl('/contribute/faq', siteOrigin))}`,
          blocks,
          '> 🔎 站内搜索码：在网站搜索 **#P-START-FAQ** 可浏览常见问题汇总',
          notices,
          buttons,
          isC2C,
        );
      }

      if (bareKind === 'bind') {
        const acctCode = quickCodeOf('/account/');
        const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';
        const blocks = [
          '# 🔗 绑定 SCSWiki 网站账号',
          '_绑定后即可在 QQ 查看个人贡献积分、榜单名次与投稿审核进度：_',
          [
            '1. **登录网站** — 进入个人中心「QQ 绑定」',
            '2. **生成绑定码** — 获取 10 分钟有效的 6 位码',
            '3. **发送指令** — 在群内或私聊发送 **/bind 6位码**',
          ].join('\n'),
        ];
        const buttons: ButtonSpec[][] = [
          [
            { kind: 'url', label: '获取绑定码', url: accountUrl, style: 4 },
            { kind: 'cmd', label: '我的贡献', data: '/me', style: 1 },
            { kind: 'cmd', label: '贡献排行', data: '/rank', style: 0 },
          ],
        ];
        return finalizeCard(
          blocks,
          `> 🔐 账号中心：${mdLink('前往个人中心获取绑定码', accountUrl)}（搜索码 **${acctSearchCode}**）`,
          blocks,
          `> 🔎 站内搜索码：**${acctSearchCode}**（登录网站进入「个人中心 › QQ 绑定」获取 6 位码）`,
          notices,
          buttons,
          isC2C,
        );
      }

      const blocks = [
        '# 📖 SCSWiki 知识库助手',
        '_西华师大计算机学院共建知识库 · 群聊快捷导航_',
        '### 📚 课程与办事',
        [
          '- **/docs 课程名** — 检索试卷、笔记与实训包',
          '- **/guide 关键词** — 查询转专业、选课与校园服务',
        ].join('\n'),
        '### 🏆 赛事与问答',
        [
          '- **/events [关键词]** — 查看学科竞赛与活动日程',
          '- **/ask 问题** — 基于站内资料的 AI 解答（也可直接 @提问）',
        ].join('\n'),
        '### 👤 共建与积分',
        [
          '- **/rank [all]** — 查看本学期或历史总贡献榜',
          '- **/me** ｜ **/bind 6位码** ｜ **/unbind** — 账号绑定与个人积分',
        ].join('\n'),
      ];
      const buttons: ButtonSpec[][] = [
        [
          { kind: 'cmd', label: '课程资料', data: '/docs', style: 1 },
          { kind: 'cmd', label: '校园指南', data: '/guide', style: 1 },
          { kind: 'cmd', label: '竞赛活动', data: '/events', style: 1 },
        ],
        [
          { kind: 'cmd', label: '贡献排行', data: '/rank', style: 1 },
          { kind: 'cmd', label: '我的贡献', data: '/me', style: 0 },
          { kind: 'url', label: '打开知识库', url: rootUrl, style: 4 },
        ],
      ];
      return finalizeCard(
        blocks,
        `> 🌐 站点直达：${mdLink('打开 SCSWiki 首页', rootUrl)} ｜ ${mdLink('参与知识共建', contributeUrl)}`,
        blocks,
        '> 💡 提示：直接 @提问 即可触发 AI 问答，或发送如 **#M-OS** 的站内搜索码直达对应词条',
        notices,
        buttons,
        isC2C,
      );
    }

    case 'materials': {
      if (envelope.items.length === 0) {
        const emptyButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '操作系统', data: '/docs 操作系统', style: 1 },
            { kind: 'cmd', label: '计算机网络', data: '/docs 计算机网络', style: 1 },
            { kind: 'cmd', label: '数据结构', data: '/docs 数据结构', style: 1 },
          ],
          [
            { kind: 'cmd', label: '换门课程', data: '/docs', style: 0 },
            { kind: 'url', label: '全部资料库', url: materialsIndexUrl, style: 4 },
          ],
        ];
        if (!coreBody.startsWith('📚')) {
          return finalizeCard(
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 📂 资料总览：${mdLink('浏览全部课程资料', materialsIndexUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/docs 操作系统** 或 **#M-OS** 检索课程资料',
            notices,
            emptyButtons,
            isC2C,
          );
        }
        const rest = coreBody.replace(/^📚[^\n]*\n?/u, '').trim();
        return finalizeCard(
          ['# 📚 课程资料检索', ...renderBodyBlocks(rest, false)],
          `> 📂 资料总览：${mdLink('浏览全部课程资料', materialsIndexUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
          ['# 📚 课程资料检索', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：可换个课程简称或发送如 **#M-OS** 的站内搜索码重试',
          notices,
          emptyButtons,
          isC2C,
        );
      }

      const first = envelope.items[0]!;
      const courseLinks = cleanInline(first.course, false);
      const courseSafe = cleanInline(first.course, true);
      const firstUrl = resolvePlaceUrl(first, siteOrigin, '/materials/');

      const listLinks = envelope.items
        .map((item, idx) => {
          const meta = [cleanInline(item.format, false), cleanInline(item.sizeLabel, false)]
            .filter(Boolean)
            .join(' · ');
          const itemUrl = resolvePlaceUrl(item, siteOrigin, '/materials/');
          const suffix =
            item.searchCode !== first.searchCode
              ? ` · ${mdLink(`打开${cleanInline(item.course, false)}资料页`, itemUrl)}`
              : '';
          return `${idx + 1}. **${cleanInline(item.title, false)}**${meta ? ` _（${meta}）_` : ''}${suffix}`;
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const meta = [cleanInline(item.format, true), cleanInline(item.sizeLabel, true)]
            .filter(Boolean)
            .join(' · ');
          return `${idx + 1}. **${cleanInline(item.title, true)}**${meta ? ` _（${meta}）_` : ''}`;
        })
        .join('\n');

      const footerLinks = renderConciseSourceFooter(
        '课程主页',
        first,
        siteOrigin,
        false,
        '/materials/',
      );
      const footerSafe = renderConciseSourceFooter(
        '课程主页',
        first,
        siteOrigin,
        true,
        '/materials/',
      );

      const buttons: ButtonSpec[][] = [
        [
          { kind: 'url', label: '打开资料页', url: firstUrl, style: 4 },
          { kind: 'cmd', label: '换门课程', data: '/docs', style: 1 },
          { kind: 'cmd', label: '贡献排行', data: '/rank', style: 0 },
        ],
      ];

      return finalizeCard(
        [
          `# 📚 课程资料 · ${courseLinks}`,
          `_共收录 **${envelope.meta.total}** 份资料（点击链接或用搜索码直达下载）_`,
          listLinks,
        ],
        footerLinks,
        [
          `# 📚 课程资料 · ${courseSafe}`,
          `_共收录 **${envelope.meta.total}** 份资料（可在站内用搜索码直达下载）_`,
          listSafe,
        ],
        footerSafe,
        notices,
        buttons,
        isC2C,
      );
    }

    case 'events': {
      const eventButtons: ButtonSpec[][] = [
        [
          { kind: 'cmd', label: 'ICPC赛事', data: '/events ICPC', style: 1 },
          { kind: 'cmd', label: '蓝桥杯', data: '/events 蓝桥杯', style: 1 },
        ],
        [
          { kind: 'cmd', label: '全部赛事', data: '/events', style: 0 },
          { kind: 'url', label: '赛事总览', url: eventsIndexUrl, style: 4 },
        ],
      ];

      if (envelope.items.length === 0) {
        if (!coreBody.startsWith('🏆')) {
          return finalizeCard(
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 🌐 赛事导航：${mdLink('浏览全部竞赛与活动', eventsIndexUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/events ICPC** 或 **/events** 查看常设赛事',
            notices,
            eventButtons,
            isC2C,
          );
        }
        const rest = coreBody.replace(/^🏆[^\n]*\n?/u, '').trim();
        return finalizeCard(
          ['# 🏆 竞赛与校园活动', ...renderBodyBlocks(rest, false)],
          `> 🌐 赛事导航：${mdLink('浏览全部竞赛与活动', eventsIndexUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
          ['# 🏆 竞赛与校园活动', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：发送 **/events** 查看全部常设赛事，或发送如 **#E-ICPC** 的搜索码直达赛事页',
          notices,
          eventButtons,
          isC2C,
        );
      }

      const first = envelope.items[0]!;
      const shown = envelope.items.length;
      const subtitle = `_共匹配 **${envelope.meta.total}** 项赛事（当前展示前 ${shown} 项）_`;

      const listLinks = envelope.items
        .map((item, idx) => {
          const itemUrl = resolvePlaceUrl(item, siteOrigin, '/events/');
          const review = item.needsReview ? '（待核验）' : '';
          return [
            `${idx + 1}. **${cleanInline(item.title, false)}**`,
            `    - _日程状态_：${cleanInline(item.schedule, false)}${review} · ${mdLink('详情', itemUrl)}`,
          ].join('\n');
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const review = item.needsReview ? '（待核验）' : '';
          const code = cleanInline(item.searchCode, true);
          const codePart = code ? `（**${code}**）` : '';
          return [
            `${idx + 1}. **${cleanInline(item.title, true)}**`,
            `    - _日程状态_：${cleanInline(item.schedule, true)}${review}${codePart}`,
          ].join('\n');
        })
        .join('\n');

      return finalizeCard(
        ['# 🏆 竞赛与校园活动', subtitle, listLinks],
        renderConciseSourceFooter('赛事主页', first, siteOrigin, false, '/events/'),
        ['# 🏆 竞赛与校园活动', subtitle, listSafe],
        renderConciseSourceFooter('赛事主页', first, siteOrigin, true, '/events/'),
        notices,
        eventButtons,
        isC2C,
      );
    }

    case 'page_lookup': {
      if (envelope.items.length === 0) {
        const emptyButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '本科转专业', data: '/guide 转专业', style: 1 },
            { kind: 'cmd', label: '新生作息', data: '/guide 作息', style: 1 },
          ],
          [
            { kind: 'cmd', label: '换个词查', data: '/guide', style: 0 },
            { kind: 'cmd', label: 'AI提问', data: '/ask', style: 1 },
            { kind: 'url', label: '打开知识库', url: rootUrl, style: 4 },
          ],
        ];
        if (!coreBody.startsWith('🧭')) {
          return finalizeCard(
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`,
            ['# ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/guide 转专业** 或 **#P-START-SH** 检索校园指南',
            notices,
            emptyButtons,
            isC2C,
          );
        }
        const rest = coreBody.replace(/^🧭[^\n]*\n?/u, '').trim();
        return finalizeCard(
          ['# 🧭 校园指南检索', ...renderBodyBlocks(rest, false)],
          `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`,
          ['# 🧭 校园指南检索', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：可换个关键词，或发送 **/ask 你的问题** 获取 AI 知识库解答',
          notices,
          emptyButtons,
          isC2C,
        );
      }

      const first = envelope.items[0]!;
      const firstUrl = resolvePlaceUrl(first, siteOrigin, '/');
      const firstLine = coreBody.split('\n')[0] ?? '';
      const parsedKeyword = /^🧭\s*校园指南(?:检索)?\s*·\s*(.+?)\s*(?:（共|$)/u.exec(
        firstLine,
      )?.[1];
      const rawArgKeyword = normalizeRawInput(options.rawText).replace(
        /^\/(?:guide|service|find|search|服务|找)\s+/iu,
        '',
      );
      const rawKeyword = parsedKeyword || rawArgKeyword || first.title;
      const kwLinks = cleanInline(rawKeyword, false);
      const kwSafe = cleanInline(rawKeyword, true);
      const subtitle = `_共找到 **${envelope.meta.total}** 篇相关词条_`;

      const listLinks = envelope.items
        .map((item, idx) => {
          const title = cleanInline(item.title, false);
          const summary = cleanInline(item.summary, false);
          const itemUrl = resolvePlaceUrl(item, siteOrigin, '/');
          const desc = summary && summary !== title ? ` — ${summary}` : '';
          return `${idx + 1}. **${title}**${desc} · ${mdLink('阅读全文', itemUrl)}`;
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const title = cleanInline(item.title, true);
          const summary = cleanInline(item.summary, true);
          const code = cleanInline(item.searchCode, true);
          const desc = summary && summary !== title ? ` — ${summary}` : '';
          const codePart = code ? `（**${code}**）` : '';
          return `${idx + 1}. **${title}**${desc}${codePart}`;
        })
        .join('\n');

      const buttons: ButtonSpec[][] = [
        [
          { kind: 'url', label: '阅读首篇', url: firstUrl, style: 4 },
          { kind: 'cmd', label: '换个词查', data: '/guide', style: 1 },
          { kind: 'cmd', label: 'AI提问', data: '/ask', style: 1 },
        ],
      ];

      return finalizeCard(
        [kwLinks ? `# 🧭 校园指南 · ${kwLinks}` : '# 🧭 校园指南', subtitle, listLinks],
        renderConciseSourceFooter('指南来源', first, siteOrigin, false, '/'),
        [kwSafe ? `# 🧭 校园指南 · ${kwSafe}` : '# 🧭 校园指南', subtitle, listSafe],
        renderConciseSourceFooter('指南来源', first, siteOrigin, true, '/'),
        notices,
        buttons,
        isC2C,
      );
    }

    case 'leaderboard': {
      const firstLine = coreBody.split('\n')[0] ?? '🏅 共建贡献榜';
      const normalizedRaw = normalizeRawInput(options.rawText);
      const isAllTime =
        firstLine.includes('贡献总榜') ||
        firstLine.includes('历史总榜') ||
        /^\/(?:rank|top|leaderboard|排行|榜)\s+(?:all|总榜)$/iu.test(normalizedRaw);

      const extractedScope = /^🏅\s*共建贡献榜\s*·\s*(.+)$/u
        .exec(firstLine)?.[1]
        ?.replace(/学期贡献榜$/u, '学期榜')
        .trim();
      const scopeLinks = isAllTime
        ? '历史总榜'
        : cleanInline(extractedScope || '本学期贡献榜', false);
      const scopeSafe = isAllTime
        ? '历史总榜'
        : cleanInline(extractedScope || '本学期贡献榜', true);

      const lbCode = quickCodeOf('/leaderboard/');
      const lbPlace = {
        url: leaderboardUrl,
        breadcrumb: lbCode?.breadcrumb ?? 'SCSWiki › 贡献榜',
        searchCode: lbCode ? `#${lbCode.code}` : '#P-LEADERBOARD',
      };

      const toggleButton: ButtonSpec = isAllTime
        ? { kind: 'cmd', label: '看本学期榜', data: '/rank', style: 1 }
        : { kind: 'cmd', label: '看历史总榜', data: '/rank all', style: 1 };

      const buttons: ButtonSpec[][] = [
        [
          toggleButton,
          { kind: 'cmd', label: '我的贡献', data: '/me', style: 1 },
          { kind: 'url', label: '完整排行榜', url: leaderboardUrl, style: 4 },
        ],
      ];

      if (envelope.items.length === 0) {
        const emptyMsg = '- 当前榜单暂无积分记录，欢迎到站内提交贡献赢取积分！';
        return finalizeCard(
          ['# 🏅 共建贡献值排行榜', `_榜单范围：**${scopeLinks}**_`, emptyMsg],
          renderConciseSourceFooter('完整榜单', lbPlace, siteOrigin, false, '/leaderboard/'),
          ['# 🏅 共建贡献值排行榜', `_榜单范围：**${scopeSafe}**_`, emptyMsg],
          renderConciseSourceFooter('完整榜单', lbPlace, siteOrigin, true, '/leaderboard/'),
          notices,
          buttons,
          isC2C,
        );
      }

      const medalOf = (rank: number) =>
        rank === 1 ? '🥇 ' : rank === 2 ? '🥈 ' : rank === 3 ? '🥉 ' : '';

      const listLinks = envelope.items
        .map(
          (item) =>
            `${item.rank}. ${medalOf(item.rank)}**${cleanInline(item.displayName, false)}** — **${item.points}** 贡献值`,
        )
        .join('\n');
      const listSafe = envelope.items
        .map(
          (item) =>
            `${item.rank}. ${medalOf(item.rank)}**${cleanInline(item.displayName, true)}** — **${item.points}** 贡献值`,
        )
        .join('\n');

      return finalizeCard(
        ['# 🏅 共建贡献值排行榜', `_榜单范围：**${scopeLinks}**_`, listLinks],
        renderConciseSourceFooter('完整榜单', lbPlace, siteOrigin, false, '/leaderboard/'),
        ['# 🏅 共建贡献值排行榜', `_榜单范围：**${scopeSafe}**_`, listSafe],
        renderConciseSourceFooter('完整榜单', lbPlace, siteOrigin, true, '/leaderboard/'),
        notices,
        buttons,
        isC2C,
      );
    }

    case 'qq_binding': {
      const acctCode = quickCodeOf('/account/');
      const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';

      if (envelope.items.length > 0) {
        const row = envelope.items[0] as Record<string, unknown>;
        const rawName = typeof row.displayName === 'string' ? row.displayName : '';
        const nameLinks = cleanInline(rawName, false);
        const nameSafe = cleanInline(rawName, true);
        const rankVal =
          isFiniteNumber(row.semesterRank) && row.semesterRank > 0
            ? row.semesterRank
            : isFiniteNumber(row.rank) && row.rank > 0
              ? row.rank
              : null;
        const pendingVal = isFiniteNumber(row.pendingSubmissions)
          ? row.pendingSubmissions
          : isFiniteNumber(row.pendingCount)
            ? row.pendingCount
            : null;
        const approvedVal = isFiniteNumber(row.approvedCount) ? row.approvedCount : null;

        const metrics: string[] = [];
        if (isFiniteNumber(row.semesterPoints)) {
          const rankSuffix = rankVal !== null ? ` _（第 ${rankVal} 名）_` : '';
          metrics.push(`- **本学期贡献**：**${row.semesterPoints}** 分${rankSuffix}`);
        }
        if (isFiniteNumber(row.totalPoints)) {
          metrics.push(`- **累计总贡献**：**${row.totalPoints}** 分`);
        }
        if (approvedVal !== null) {
          metrics.push(`- **已录用投稿**：**${approvedVal}** 篇`);
        }
        if (pendingVal !== null) {
          metrics.push(`- **待审投稿**：**${pendingVal}** 篇`);
        }

        const place = {
          url: accountUrl,
          breadcrumb: 'SCSWiki › 账号 › 我的贡献',
          searchCode: acctSearchCode,
        };
        const boundButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '贡献排行', data: '/rank', style: 1 },
            { kind: 'cmd', label: '课程资料', data: '/docs', style: 0 },
            { kind: 'url', label: '个人中心', url: accountUrl, style: 4 },
          ],
        ];
        const listBlock = metrics.join('\n');
        return finalizeCard(
          [
            '# 👤 我的共建名片',
            ...(nameLinks ? [`_绑定账号：**${nameLinks}**_`] : []),
            ...(listBlock ? [listBlock] : renderBodyBlocks(coreBody, false)),
          ],
          renderConciseSourceFooter('账号中心', place, siteOrigin, false, '/account/'),
          [
            '# 👤 我的共建名片',
            ...(nameSafe ? [`_绑定账号：**${nameSafe}**_`] : []),
            ...(listBlock ? [listBlock] : renderBodyBlocks(coreBody, true)),
          ],
          renderConciseSourceFooter('账号中心', place, siteOrigin, true, '/account/'),
          notices,
          boundButtons,
          isC2C,
        );
      }

      if (coreBody.includes('还没有绑定')) {
        const steps = [
          '1. **登录网站** — 进入个人中心「QQ 绑定」',
          '2. **获取绑定码** — 生成 10 分钟有效的 6 位码',
          '3. **发送指令** — 在此处发送 **/bind 6位码** 完成关联',
        ].join('\n');
        const unboundButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '如何绑定', data: '/bind', style: 1 },
            { kind: 'cmd', label: '贡献排行', data: '/rank', style: 0 },
            { kind: 'url', label: '去拿绑定码', url: accountUrl, style: 4 },
          ],
        ];
        return finalizeCard(
          ['# 👤 我的共建名片', '_还没有绑定 SCSWiki 网站账号_', steps],
          `> 🔐 账号中心：${mdLink('前往个人中心获取绑定码', accountUrl)}（搜索码 **${acctSearchCode}**）`,
          ['# 👤 我的共建名片', '_还没有绑定 SCSWiki 网站账号_', steps],
          `> 🔎 站内搜索码：**${acctSearchCode}**（进入「个人中心 › QQ 绑定」获取绑定码）`,
          notices,
          unboundButtons,
          isC2C,
        );
      }

      // Group chat bound profile: omits private pending count
      const lines = coreBody.split('\n');
      const titleLine = lines[0] ?? '👤 我的共建名片';
      const parsedName = /^👤\s*我的共建名片\s*·\s*(.+)$/u.exec(titleLine)?.[1]?.trim() ?? '';
      const rest = lines
        .slice(1)
        .join('\n')
        .replace(/：\s*(\d+)\s*(分|篇|贡献值)/gu, '：**$1** $2');
      const groupBoundButtons: ButtonSpec[][] = [
        [
          { kind: 'cmd', label: '贡献排行', data: '/rank', style: 1 },
          { kind: 'cmd', label: '课程资料', data: '/docs', style: 0 },
          { kind: 'url', label: '个人中心', url: accountUrl, style: 4 },
        ],
      ];
      return finalizeCard(
        [
          '# 👤 我的共建名片',
          ...(parsedName ? [`_绑定账号：**${cleanInline(parsedName, false)}**_`] : []),
          ...renderBodyBlocks(rest, false),
        ],
        `> 🌐 共建导航：${mdLink('查看共建贡献榜', leaderboardUrl)} ｜ ${mdLink('打开 SCSWiki 首页', rootUrl)}`,
        [
          '# 👤 我的共建名片',
          ...(parsedName ? [`_绑定账号：**${cleanInline(parsedName, true)}**_`] : []),
          ...renderBodyBlocks(rest, true),
        ],
        '> 💡 提示：发送 **/rank** 查看共建贡献榜，私聊发送 **/me** 可查看完整名片与待审投稿',
        notices,
        groupBoundButtons,
        isC2C,
      );
    }

    case 'bind': {
      const acctCode = quickCodeOf('/account/');
      const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';

      if (envelope.items.length > 0) {
        const displayNameLinks = cleanInline(envelope.items[0]!.displayName, false);
        const displayNameSafe = cleanInline(envelope.items[0]!.displayName, true);
        const listOf = (name: string) =>
          [
            `- **绑定账号**：已关联到「**${name}**」`,
            '- **后续操作**：发送 **/me** 查看贡献与名片，发送 **/unbind** 可随时解除绑定',
          ].join('\n');
        const okButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '我的贡献', data: '/me', style: 1 },
            { kind: 'cmd', label: '贡献排行', data: '/rank', style: 1 },
            { kind: 'url', label: '个人中心', url: accountUrl, style: 4 },
          ],
        ];
        return finalizeCard(
          ['# ✅ 账号绑定成功', '_已成功关联 SCSWiki 网站账号_', listOf(displayNameLinks)],
          `> 🌐 站点导航：${mdLink('前往我的贡献主页', accountUrl)} ｜ ${mdLink('参与站内共建', contributeUrl)}`,
          ['# ✅ 账号绑定成功', '_已成功关联 SCSWiki 网站账号_', listOf(displayNameSafe)],
          '> 💡 提示：私聊发送 **/me** 可查看待审投稿进度与审核通过通知',
          notices,
          okButtons,
          isC2C,
        );
      }

      const needsUnbind = coreBody.includes('/unbind');
      const errButtons: ButtonSpec[][] = needsUnbind
        ? [
            [
              { kind: 'cmd', label: '我的贡献', data: '/me', style: 1 },
              { kind: 'cmd', label: '解除绑定', data: '/unbind', style: 3 },
              { kind: 'url', label: '个人中心', url: accountUrl, style: 4 },
            ],
          ]
        : [
            [
              { kind: 'url', label: '获取绑定码', url: accountUrl, style: 4 },
              { kind: 'cmd', label: '绑定步骤', data: '/bind', style: 1 },
              { kind: 'cmd', label: '我的贡献', data: '/me', style: 0 },
            ],
          ];

      return finalizeCard(
        ['# ⚠️ 账号绑定提示', ...renderBodyBlocks(coreBody, false)],
        `> 🔐 获取绑定码：${mdLink('前往 SCSWiki 个人中心', accountUrl)}（搜索码 **${acctSearchCode}**）`,
        ['# ⚠️ 账号绑定提示', ...renderBodyBlocks(coreBody, true)],
        `> 🔎 站内搜索码：**${acctSearchCode}**（登录网站进入「个人中心 › QQ 绑定」获取 6 位绑定码）`,
        notices,
        errButtons,
        isC2C,
      );
    }

    case 'unbind': {
      const acctCode = quickCodeOf('/account/');
      const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';
      const isUnbound = coreBody.includes('已解除绑定');
      const heading = isUnbound ? '# 🔓 已解除绑定' : '# 🔓 账号解绑提示';
      const rest = coreBody.replace(/^🔓[^\n]*\n?/u, '').trim();
      const buttons: ButtonSpec[][] = [
        [
          { kind: 'cmd', label: '如何绑定', data: '/bind', style: 1 },
          { kind: 'cmd', label: '贡献排行', data: '/rank', style: 0 },
          { kind: 'url', label: '个人中心', url: accountUrl, style: 4 },
        ],
      ];
      return finalizeCard(
        [heading, ...renderBodyBlocks(rest || coreBody, false)],
        `> 🔐 账号中心：${mdLink('前往 SCSWiki 个人中心', accountUrl)}（搜索码 **${acctSearchCode}**）`,
        [heading, ...renderBodyBlocks(rest || coreBody, true)],
        `> 🔎 站内搜索码：**${acctSearchCode}**`,
        notices,
        buttons,
        isC2C,
      );
    }

    case 'ask': {
      if (coreBody.startsWith('🛡️')) {
        const rest = coreBody.replace(/^🛡️[^\n]*\n?/u, '').trim();
        const privacyUrl = buildSiteUrl('/about/privacy-boundary', siteOrigin);
        const privacyCode = quickCodeOf('/about/privacy-boundary');
        const privacyPlace = {
          url: privacyUrl,
          breadcrumb: privacyCode?.breadcrumb ?? 'SCSWiki 关于与贡献 › 隐私与内容边界',
          searchCode: privacyCode ? `#${privacyCode.code}` : '#P-ABOUT-PRIVACY-BOUNDARY',
        };
        const privacyButtons: ButtonSpec[][] = [
          [
            { kind: 'url', label: '隐私说明', url: privacyUrl, style: 4 },
            { kind: 'cmd', label: '查课程资料', data: '/docs', style: 1 },
            { kind: 'cmd', label: '查办事指南', data: '/guide', style: 1 },
          ],
        ];
        return finalizeCard(
          ['# 🛡️ 隐私与安全提醒', ...renderBodyBlocks(rest, false)],
          renderConciseSourceFooter(
            '参考来源',
            privacyPlace,
            siteOrigin,
            false,
            '/about/privacy-boundary',
          ),
          ['# 🛡️ 隐私与安全提醒', ...renderBodyBlocks(rest, true)],
          renderConciseSourceFooter(
            '参考来源',
            privacyPlace,
            siteOrigin,
            true,
            '/about/privacy-boundary',
          ),
          notices,
          privacyButtons,
          isC2C,
        );
      }

      const questionLinks = extractAskQuestionQuote(options.rawText, false);
      const questionSafe = extractAskQuestionQuote(options.rawText, true);

      if (coreBody.startsWith('🔎') || (envelope.items.length === 0 && envelope.meta.degraded)) {
        const rest = coreBody.replace(/^🔎[^\n]*\n?/u, '').trim();
        const bodyText =
          rest ||
          '你可以换个具体关键词再试（如：**/ask 转专业条件**），或到 SCSWiki 站内提交补充词条赢取贡献值！';
        const emptyButtons: ButtonSpec[][] = [
          [
            { kind: 'url', label: '参与共建', url: contributeUrl, style: 4 },
            { kind: 'cmd', label: '查课程资料', data: '/docs', style: 1 },
            { kind: 'cmd', label: '查办事指南', data: '/guide', style: 1 },
          ],
        ];
        return finalizeCard(
          [
            '# 🔎 暂未收录相关词条',
            ...(questionLinks ? [questionLinks] : []),
            ...renderBodyBlocks(bodyText, false),
          ],
          `> 🌐 参与共建：${mdLink('打开 SCSWiki 首页', rootUrl)} ｜ ${mdLink('提交补充词条', contributeUrl)}`,
          [
            '# 🔎 暂未收录相关词条',
            ...(questionSafe ? [questionSafe] : []),
            ...renderBodyBlocks(bodyText, true),
          ],
          '> 💡 提示：发送 **/guide 关键词** 检索指南，或到站内「参与共建」补充词条（搜索码 **#P-CONTRIBUTE**）',
          notices,
          emptyButtons,
          isC2C,
        );
      }

      if (!coreBody.startsWith('💡') && !coreBody.startsWith('📄') && envelope.items.length === 0) {
        const invalidButtons: ButtonSpec[][] = [
          [
            { kind: 'cmd', label: '宿舍门禁', data: '/ask 宿舍门禁与熄灯时间', style: 1 },
            { kind: 'cmd', label: '查课程资料', data: '/docs', style: 1 },
            { kind: 'cmd', label: '查办事指南', data: '/guide', style: 1 },
          ],
        ];
        return finalizeCard(
          ['# ⚠️ 提问格式提示', ...renderBodyBlocks(coreBody, false)],
          `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`,
          ['# ⚠️ 提问格式提示', ...renderBodyBlocks(coreBody, true)],
          '> 💡 示例：发送 **/ask 宿舍门禁时间** 获取 AI 知识库解答',
          notices,
          invalidButtons,
          isC2C,
        );
      }

      const isExtract = envelope.meta.degraded && coreBody.startsWith('📄');
      const heading = isExtract ? '# 📄 站内原文摘录' : '# 💡 知识库解答';
      const rest = coreBody.replace(/^(?:💡\s*知识库解答|📄\s*站内原文摘录)\s*\n?/u, '').trim();

      const source = envelope.items[0];
      const sourceUrl = source ? resolvePlaceUrl(source, siteOrigin, '/') : undefined;
      const footerLinks = source
        ? renderConciseSourceFooter('参考来源', source, siteOrigin, false, '/')
        : `> 🌐 站点导航：${mdLink('打开 SCSWiki 首页', rootUrl)}`;
      const footerSafe = source
        ? renderConciseSourceFooter('参考来源', source, siteOrigin, true, '/')
        : '> 💡 提示：发送 **/help** 查看全部指令';

      const askButtons: ButtonSpec[][] = [
        [
          ...(sourceUrl
            ? [{ kind: 'url' as const, label: '查看原文', url: sourceUrl, style: 4 as const }]
            : []),
          { kind: 'cmd', label: '查课程资料', data: '/docs', style: 1 },
          { kind: 'cmd', label: '查办事指南', data: '/guide', style: 1 },
        ],
      ];

      return finalizeCard(
        [heading, ...(questionLinks ? [questionLinks] : []), ...renderBodyBlocks(rest, false)],
        footerLinks,
        [heading, ...(questionSafe ? [questionSafe] : []), ...renderBodyBlocks(rest, true)],
        footerSafe,
        notices,
        askButtons,
        isC2C,
      );
    }
  }
}
