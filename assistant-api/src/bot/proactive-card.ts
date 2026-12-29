import { assertQqSafe, toQqSafeText, type BotBroadcastInput } from '@scswiki/shared';
import type { DigestDocs } from '../db/schema/broadcasts';
import { buildKeyboardPair, mdLink } from './qq-markdown';
import { cleanQqPlainText } from './sanitize';

const hardBreak = '  \n';
const home = mdLink('scswiki.com', 'https://scswiki.com');
// Bare domains are also rejected by assertQqSafe.
const safeHome = 'scswiki 点 com';

// Only templates may add Markdown, links or mentions. Treat titles, handles and git
// summaries as untrusted single-line text even on the link-enabled tier.
export function cardText(value: string, limit = 100) {
  const safe = toQqSafeText(value)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}<>@*_`#~|\[\]\\]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...safe];
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : safe;
}

function card(title: string, lines: string[], footer: (link: string) => string, digest = false) {
  const body = '### ' + title + '\n\n' + lines.map((line) => '• ' + line).join(hardBreak);
  const render = (link: string) => body + '\n\n> ' + footer(link);
  const markdownSafe = render(safeHome);
  const plainSafe = toQqSafeText(cleanQqPlainText(markdownSafe));
  const keyboards = buildKeyboardPair(
    [
      { kind: 'cmd', label: '📚查资料', data: '/docs', style: 1 },
      digest
        ? { kind: 'cmd', label: '🏆看排行', data: '/rank' }
        : { kind: 'cmd', label: '🧭查指南', data: '/guide' },
    ],
    false,
  );
  assertQqSafe({ markdownSafe, plainSafe, keyboard: keyboards.keyboardCommandsOnly });
  return { markdownWithLinks: render(home), markdownSafe, plainSafe, ...keyboards };
}

export function announcement(input: BotBroadcastInput) {
  if ('preset' in input) {
    return card(
      '📱 SCSWiki 手机版 App 正式上线',
      [
        '**随身秒查**：免开浏览器，随时翻阅 142 篇学院指南',
        '**三维定制**：按年级 × 专业定制你的首页',
        '**课程试卷**：应用内直接在线打开，支持按需离线',
        '**AI 随身快问**：带着你的专业背景回答问题',
      ],
      (link) => `电脑或手机访问 ${link} 首页，国内云服务器高速直下 **27 MB** 极速包。`,
    );
  }
  const note = cardText(input.footerNote ?? '');
  return card(
    cardText(input.title, 48),
    input.items.map((item) => cardText(item)),
    (link) => [note, link].filter(Boolean).join(' ｜ '),
  );
}

export type DigestEntry = {
  category: '新增资料' | '新增赛事' | '指南更新';
  title: string;
  author: string | null;
};

export function digestCard(entries: DigestEntry[], docs: DigestDocs) {
  const lines: string[] = [];
  if (docs.appRelease) {
    const { version, notes } = docs.appRelease;
    const summary = notes
      .slice(0, 2)
      .map((note) => cardText(note, 30))
      .filter(Boolean);
    summary.push('打开 App 自动检测升级');
    // Punctuation can complete a URL scheme at the boundary of a note.
    const detail = `SCSWiki 手机版 v${cardText(version, 24)}（${summary.join('，')}）`;
    lines.push('**📱 客户端更新**：' + toQqSafeText(detail));
  }
  for (const category of ['新增资料', '新增赛事', '指南更新'] as const) {
    const items = entries.filter((entry) => entry.category === category);
    const titles = items.slice(0, 2).map((item) => {
      const name = item.author ? cardText(item.author, 16) : '';
      return cardText(item.title, 48) + (name ? `（${name}）` : '');
    });
    const count = items.length + (category === '指南更新' ? docs.count : 0);
    if (!count) continue;
    if (category === '指南更新')
      titles.push(...docs.titles.slice(0, 3 - titles.length).map((title) => cardText(title, 48)));
    const more = count > titles.length ? ` 等 ${count} 项` : '';
    lines.push(`**${category}**：${titles.join('、')}${more}`);
  }
  return card('☀️ SCSWiki 知识库今日更新早报', lines, (link) => `在 ${link} 查看全部更新`, true);
}
