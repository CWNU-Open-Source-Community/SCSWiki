import {
  QqUnsafeError,
  assertQqSafe,
  quickCodeOf,
  resolveQuickCode,
  toQqSafeText,
  type BotCommandResponse,
} from '@scswiki/shared';
import { blocked } from './format';

export type QqMarkdownPair = {
  markdownWithLinks: string;
  markdownSafe: string;
};

export type BuildQqMarkdownOptions = {
  siteOrigin?: string;
};

const DEFAULT_SITE_ORIGIN = 'https://scswiki.com';

const tableSeparatorPattern = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const horizontalRulePattern = /^\s*(?:---+|\*\*\*+|___+)\s*$/;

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

function cleanInline(raw: string, safe: boolean): string {
  const base = stripBackticksAndTables(raw).replace(/\s+/g, ' ').trim();
  return safe ? toQqSafeText(base).trim() : base;
}

function prettyBreadcrumb(raw: string, safe: boolean): string {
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

function renderPlaceFooter(
  place: { breadcrumb: string; searchCode: string; url?: string },
  siteOrigin: string,
  safe: boolean,
  fallbackPath = '/',
): string {
  const crumb = prettyBreadcrumb(place.breadcrumb, safe);
  const code = cleanInline(place.searchCode, safe);
  if (!safe) {
    const url = resolvePlaceUrl(place, siteOrigin, fallbackPath);
    const codePart = code ? `（搜索码 **${code}**）` : '';
    return `> 📍 来源：${mdLink(crumb || '打开 SCSWiki 页面', url)}${codePart}`;
  }
  const lines: string[] = [];
  if (crumb) lines.push(`> 📍 来源：${crumb}`);
  if (code) lines.push(`> 🔎 站内搜索码：**${code}**`);
  return lines.length > 0 ? lines.join('\n') : '> 💡 提示：发送 **/help** 查看全部指令';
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
  if (!candidate) return `## 📢 内容展示提示\n\n${blocked}`;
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
      return `## 📢 内容展示提示\n\n${blocked}`;
    }
  }
}

function finalizePair(
  blocksLinks: string[],
  footerLinks: string,
  blocksSafe: string[],
  footerSafe: string,
  notices: readonly string[],
): QqMarkdownPair {
  const noticesLinks = renderNoticesQuote(notices, false);
  const noticesSafe = renderNoticesQuote(notices, true);
  const markdownWithLinks = stripBackticksAndTables(
    assembleCard(blocksLinks, footerLinks, noticesLinks),
  ).trim();
  const markdownSafe = ensureSafeMarkdown(assembleCard(blocksSafe, footerSafe, noticesSafe));
  return { markdownWithLinks, markdownSafe };
}

export function buildQqErrorMarkdown(
  message: string,
  siteOrigin = DEFAULT_SITE_ORIGIN,
): QqMarkdownPair {
  const rootUrl = buildSiteUrl('/', siteOrigin);
  const cleanLinks = boldCommandsAndCodes(cleanInline(message, false));
  const cleanSafe = boldCommandsAndCodes(cleanInline(message, true));
  return finalizePair(
    ['## ⚠️ 服务提示', cleanLinks],
    `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
    ['## ⚠️ 服务提示', cleanSafe],
    '> 💡 提示：发送 **/help** 查看可用指令与查询示例',
    [],
  );
}

export function buildQqMarkdown(
  envelope: BotCommandResponse,
  options: BuildQqMarkdownOptions = {},
): QqMarkdownPair {
  const siteOrigin = normalizeSiteOrigin(options.siteOrigin);
  const rootUrl = buildSiteUrl('/', siteOrigin);
  const leaderboardUrl = buildSiteUrl('/leaderboard/', siteOrigin);
  const accountUrl = buildSiteUrl('/account/', siteOrigin);
  const contributeUrl = buildSiteUrl('/contribute/', siteOrigin);
  const materialsIndexUrl = buildSiteUrl('/materials/', siteOrigin);
  const eventsIndexUrl = buildSiteUrl('/events/', siteOrigin);
  const notices = envelope.meta.notices;
  const coreBody = extractCoreBody(envelope);

  if (coreBody === blocked) {
    return finalizePair(
      ['## 📢 内容展示提示', blocked],
      `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
      ['## 📢 内容展示提示', blocked],
      '> 💡 提示：发送 **/help** 查看全部指令',
      notices,
    );
  }

  switch (envelope.command) {
    case 'help': {
      const commandList = [
        '- **/docs 操作系统** — 检索课程资料',
        '- **/events ICPC** — 查询竞赛与活动',
        '- **/guide 转专业** — 检索校园办事指南',
        '- **/ask 门禁时间** — AI 知识库问答',
        '- **/rank** — 查看共建贡献榜（总榜：**/rank all**）',
        '- **/me** ｜ **/bind 6位码** ｜ **/unbind** — 账号与积分',
      ].join('\n');
      return finalizePair(
        ['## 📖 SCSWiki 助手指令', commandList],
        `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)} ｜ ${mdLink('共建贡献榜', leaderboardUrl)}`,
        ['## 📖 SCSWiki 助手指令', commandList],
        '> 💡 提示：直接发送问题即可触发 AI 问答，或发送如 **#M-OS** 的站内搜索码直达对应词条',
        notices,
      );
    }

    case 'materials': {
      if (envelope.items.length === 0) {
        if (!coreBody.startsWith('📚')) {
          return finalizePair(
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 🌐 资料总览：${mdLink('浏览全部课程资料', materialsIndexUrl)} ｜ ${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/docs 操作系统** 或 **#M-OS** 检索课程资料',
            notices,
          );
        }
        const rest = coreBody.replace(/^📚[^\n]*\n?/u, '').trim();
        return finalizePair(
          ['## 📚 课程资料检索', ...renderBodyBlocks(rest, false)],
          `> 🌐 资料总览：${mdLink('浏览全部课程资料', materialsIndexUrl)} ｜ ${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
          ['## 📚 课程资料检索', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：可换个课程简称或发送如 **#M-OS** 的站内搜索码重试',
          notices,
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
          return `${idx + 1}. **${cleanInline(item.title, false)}**${meta ? `（${meta}）` : ''}${suffix}`;
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const meta = [cleanInline(item.format, true), cleanInline(item.sizeLabel, true)]
            .filter(Boolean)
            .join(' · ');
          return `${idx + 1}. **${cleanInline(item.title, true)}**${meta ? `（${meta}）` : ''}`;
        })
        .join('\n');

      const firstCrumb = prettyBreadcrumb(first.breadcrumb, false);
      const firstCode = cleanInline(first.searchCode, false);
      const footerLinks = [
        `> 📍 来源：${mdLink(firstCrumb || `打开${courseLinks}资料页`, firstUrl)}${firstCode ? `（搜索码 **${firstCode}**）` : ''}`,
        `> 📂 课程主页：${mdLink(`打开${courseLinks}资料页`, firstUrl)}`,
      ].join('\n');

      return finalizePair(
        [`## 📚 课程资料 · ${courseLinks}（共 ${envelope.meta.total} 份）`, listLinks],
        footerLinks,
        [`## 📚 课程资料 · ${courseSafe}（共 ${envelope.meta.total} 份）`, listSafe],
        renderPlaceFooter(first, siteOrigin, true, '/materials/'),
        notices,
      );
    }

    case 'events': {
      if (envelope.items.length === 0) {
        if (!coreBody.startsWith('🏆')) {
          return finalizePair(
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 🌐 赛事导航：${mdLink('浏览全部竞赛与活动', eventsIndexUrl)} ｜ ${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/events ICPC** 或 **/events** 查看常设赛事',
            notices,
          );
        }
        const rest = coreBody.replace(/^🏆[^\n]*\n?/u, '').trim();
        return finalizePair(
          ['## 🏆 竞赛与活动', ...renderBodyBlocks(rest, false)],
          `> 🌐 赛事导航：${mdLink('浏览全部竞赛与活动', eventsIndexUrl)} ｜ ${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
          ['## 🏆 竞赛与活动', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：发送 **/events** 查看全部常设赛事，或发送如 **#E-ICPC** 的搜索码直达赛事页',
          notices,
        );
      }

      const firstLine = coreBody.split('\n')[0] ?? `🏆 竞赛与活动（共 ${envelope.meta.total} 项）`;
      const headingLinks = `## ${cleanInline(firstLine, false)}`;
      const headingSafe = `## ${cleanInline(firstLine, true)}`;
      const first = envelope.items[0]!;

      const listLinks = envelope.items
        .map((item, idx) => {
          const itemUrl = resolvePlaceUrl(item, siteOrigin, '/events/');
          const review = item.needsReview ? '（待核验）' : '';
          return `${idx + 1}. **${cleanInline(item.title, false)}** — 安排：${cleanInline(item.schedule, false)}${review} · ${mdLink('赛事详情', itemUrl)}`;
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const review = item.needsReview ? '（待核验）' : '';
          return `${idx + 1}. **${cleanInline(item.title, true)}** — 安排：${cleanInline(item.schedule, true)}${review}`;
        })
        .join('\n');

      return finalizePair(
        [headingLinks, listLinks],
        renderPlaceFooter(first, siteOrigin, false, '/events/'),
        [headingSafe, listSafe],
        renderPlaceFooter(first, siteOrigin, true, '/events/'),
        notices,
      );
    }

    case 'page_lookup': {
      if (envelope.items.length === 0) {
        if (!coreBody.startsWith('🧭')) {
          return finalizePair(
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, false)],
            `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
            ['## ⚠️ 检索输入提示', ...renderBodyBlocks(coreBody, true)],
            '> 💡 示例：发送 **/guide 转专业** 或 **#P-START-SH** 检索校园指南',
            notices,
          );
        }
        const rest = coreBody.replace(/^🧭[^\n]*\n?/u, '').trim();
        return finalizePair(
          ['## 🧭 校园指南检索', ...renderBodyBlocks(rest, false)],
          `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
          ['## 🧭 校园指南检索', ...renderBodyBlocks(rest, true)],
          '> 💡 提示：可换个关键词，或发送 **/ask 你的问题** 获取 AI 知识库解答',
          notices,
        );
      }

      const firstLine =
        coreBody.split('\n')[0] ?? `🧭 校园指南检索（共 ${envelope.meta.total} 篇）`;
      const headingLinks = `## ${cleanInline(firstLine, false)}`;
      const headingSafe = `## ${cleanInline(firstLine, true)}`;
      const first = envelope.items[0]!;

      const listLinks = envelope.items
        .map((item, idx) => {
          const title = cleanInline(item.title, false);
          const summary = cleanInline(item.summary, false);
          const itemUrl = resolvePlaceUrl(item, siteOrigin, '/');
          const desc = summary && summary !== title ? ` — ${summary}` : '';
          return `${idx + 1}. **${title}**${desc} · ${mdLink('阅读指南', itemUrl)}`;
        })
        .join('\n');

      const listSafe = envelope.items
        .map((item, idx) => {
          const title = cleanInline(item.title, true);
          const summary = cleanInline(item.summary, true);
          const desc = summary && summary !== title ? ` — ${summary}` : '';
          return `${idx + 1}. **${title}**${desc}`;
        })
        .join('\n');

      return finalizePair(
        [headingLinks, listLinks],
        renderPlaceFooter(first, siteOrigin, false, '/'),
        [headingSafe, listSafe],
        renderPlaceFooter(first, siteOrigin, true, '/'),
        notices,
      );
    }

    case 'leaderboard': {
      const firstLine = coreBody.split('\n')[0] ?? '🏅 共建贡献榜';
      const headingLinks = `## ${cleanInline(firstLine, false)}`;
      const headingSafe = `## ${cleanInline(firstLine, true)}`;
      const lbCode = quickCodeOf('/leaderboard/');
      const lbPlace = {
        url: leaderboardUrl,
        breadcrumb: lbCode?.breadcrumb ?? 'SCSWiki › 贡献榜',
        searchCode: lbCode ? `#${lbCode.code}` : '#P-LEADERBOARD',
      };

      if (envelope.items.length === 0) {
        const emptyMsg = '- 当前榜单暂无积分记录，欢迎到站内提交贡献赢取积分！';
        return finalizePair(
          [headingLinks, emptyMsg],
          renderPlaceFooter(lbPlace, siteOrigin, false, '/leaderboard/'),
          [headingSafe, emptyMsg],
          renderPlaceFooter(lbPlace, siteOrigin, true, '/leaderboard/'),
          notices,
        );
      }

      const listLinks = envelope.items
        .map(
          (item) =>
            `${item.rank}. **${cleanInline(item.displayName, false)}** — **${item.points}** 分`,
        )
        .join('\n');
      const listSafe = envelope.items
        .map(
          (item) =>
            `${item.rank}. **${cleanInline(item.displayName, true)}** — **${item.points}** 分`,
        )
        .join('\n');

      return finalizePair(
        [headingLinks, listLinks],
        renderPlaceFooter(lbPlace, siteOrigin, false, '/leaderboard/'),
        [headingSafe, listSafe],
        renderPlaceFooter(lbPlace, siteOrigin, true, '/leaderboard/'),
        notices,
      );
    }

    case 'qq_binding': {
      const acctCode = quickCodeOf('/account/');
      const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';

      if (envelope.items.length > 0) {
        const row = envelope.items[0]!;
        const rankSuffix = row.semesterRank ? `（第 ${row.semesterRank} 名）` : '';
        const list = [
          `- **本学期贡献**：${row.semesterPoints} 分${rankSuffix}`,
          `- **累计总贡献**：${row.totalPoints} 分`,
          `- **待审投稿**：${row.pendingSubmissions} 篇`,
        ].join('\n');
        const place = {
          url: accountUrl,
          breadcrumb: 'SCSWiki › 账号 › 我的贡献',
          searchCode: acctSearchCode,
        };
        return finalizePair(
          [`## 👤 我的共建名片 · ${cleanInline(row.displayName, false)}`, list],
          renderPlaceFooter(place, siteOrigin, false, '/account/'),
          [`## 👤 我的共建名片 · ${cleanInline(row.displayName, true)}`, list],
          renderPlaceFooter(place, siteOrigin, true, '/account/'),
          notices,
        );
      }

      if (coreBody.includes('还没有绑定')) {
        const steps = [
          '- 登录站点后在「账号 › QQ 绑定」获取 6 位绑定码',
          '- 在此处发送：**/bind 6位码**',
        ].join('\n');
        return finalizePair(
          ['## 👤 我的共建名片', '还没有绑定 SCSWiki 账号。', steps],
          `> 🔐 账号中心：${mdLink('前往 SCSWiki 账号绑定', accountUrl)}（搜索码 **${acctSearchCode}**）`,
          ['## 👤 我的共建名片', '还没有绑定 SCSWiki 账号。', steps],
          `> 🔎 站内搜索码：**${acctSearchCode}**（进入「账号 › QQ 绑定」获取绑定码）`,
          notices,
        );
      }

      // Group chat bound profile: omits private pending count and private account link
      const lines = coreBody.split('\n');
      const titleLine = lines[0] ?? '👤 我的共建名片';
      const rest = lines.slice(1).join('\n');
      return finalizePair(
        [`## ${cleanInline(titleLine, false)}`, ...renderBodyBlocks(rest, false)],
        `> 🌐 共建导航：${mdLink('查看共建贡献榜', leaderboardUrl)} ｜ ${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
        [`## ${cleanInline(titleLine, true)}`, ...renderBodyBlocks(rest, true)],
        '> 💡 提示：发送 **/rank** 查看共建贡献榜，私聊发送 **/me** 可查看完整名片与待审投稿',
        notices,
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
            `- **绑定账号**：已关联到「${name}」`,
            '- **后续操作**：发送 **/me** 查看贡献与名片，发送 **/unbind** 可随时解除绑定',
          ].join('\n');
        return finalizePair(
          ['## ✅ 账号绑定成功', listOf(displayNameLinks)],
          `> 🌐 站点导航：${mdLink('前往我的贡献主页', accountUrl)} ｜ ${mdLink('参与站内共建', contributeUrl)}`,
          ['## ✅ 账号绑定成功', listOf(displayNameSafe)],
          '> 💡 提示：私聊发送 **/me** 可查看待审投稿进度与审核通过通知',
          notices,
        );
      }

      return finalizePair(
        ['## ⚠️ 账号绑定提示', ...renderBodyBlocks(coreBody, false)],
        `> 🔐 获取绑定码：${mdLink('前往 SCSWiki 账号中心', accountUrl)}（搜索码 **${acctSearchCode}**）`,
        ['## ⚠️ 账号绑定提示', ...renderBodyBlocks(coreBody, true)],
        `> 🔎 站内搜索码：**${acctSearchCode}**（登录站点进入「账号 › QQ 绑定」获取 6 位绑定码）`,
        notices,
      );
    }

    case 'unbind': {
      const acctCode = quickCodeOf('/account/');
      const acctSearchCode = acctCode ? `#${acctCode.code}` : '#P-ACCOUNT';
      const isUnbound = coreBody.includes('已解除绑定');
      const heading = isUnbound ? '## 🔓 已解除绑定' : '## 🔓 账号解绑提示';
      const rest = coreBody.replace(/^🔓[^\n]*\n?/u, '').trim();
      return finalizePair(
        [heading, ...renderBodyBlocks(rest || coreBody, false)],
        `> 🔐 账号中心：${mdLink('前往 SCSWiki 账号绑定', accountUrl)}（搜索码 **${acctSearchCode}**）`,
        [heading, ...renderBodyBlocks(rest || coreBody, true)],
        `> 🔎 站内搜索码：**${acctSearchCode}**`,
        notices,
      );
    }

    case 'ask': {
      if (coreBody.startsWith('🛡️')) {
        const rest = coreBody.replace(/^🛡️[^\n]*\n?/u, '').trim();
        const privacyCode = quickCodeOf('/about/privacy-boundary');
        const privacyPlace = {
          url: buildSiteUrl('/about/privacy-boundary', siteOrigin),
          breadcrumb: privacyCode?.breadcrumb ?? 'SCSWiki 关于与贡献 › 隐私与内容边界',
          searchCode: privacyCode ? `#${privacyCode.code}` : '#P-ABOUT-PRIVACY-BOUNDARY',
        };
        return finalizePair(
          ['## 🛡️ 隐私与安全提醒', ...renderBodyBlocks(rest, false)],
          renderPlaceFooter(privacyPlace, siteOrigin, false, '/about/privacy-boundary'),
          ['## 🛡️ 隐私与安全提醒', ...renderBodyBlocks(rest, true)],
          renderPlaceFooter(privacyPlace, siteOrigin, true, '/about/privacy-boundary'),
          notices,
        );
      }

      if (coreBody.startsWith('🔎') || (envelope.items.length === 0 && envelope.meta.degraded)) {
        const rest = coreBody.replace(/^🔎[^\n]*\n?/u, '').trim();
        const bodyText =
          rest ||
          '你可以换个具体关键词再试（如：**/ask 转专业条件**），或到 SCSWiki 站内提交补充词条赢取贡献值！';
        return finalizePair(
          ['## 🔎 暂未找到相关记录', ...renderBodyBlocks(bodyText, false)],
          `> 🌐 参与共建：${mdLink('访问 SCSWiki 知识库', rootUrl)} ｜ ${mdLink('提交补充词条', contributeUrl)}`,
          ['## 🔎 暂未找到相关记录', ...renderBodyBlocks(bodyText, true)],
          '> 💡 提示：发送 **/guide 关键词** 检索指南，或到站内「参与共建」补充词条（搜索码 **#P-CONTRIBUTE**）',
          notices,
        );
      }

      if (!coreBody.startsWith('💡') && !coreBody.startsWith('📄') && envelope.items.length === 0) {
        return finalizePair(
          ['## ⚠️ 提问格式提示', ...renderBodyBlocks(coreBody, false)],
          `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`,
          ['## ⚠️ 提问格式提示', ...renderBodyBlocks(coreBody, true)],
          '> 💡 示例：发送 **/ask 宿舍门禁时间** 获取 AI 知识库解答',
          notices,
        );
      }

      const isExtract = envelope.meta.degraded && coreBody.startsWith('📄');
      const heading = isExtract ? '## 📄 站内原文摘录' : '## 💡 知识库解答';
      const rest = coreBody.replace(/^(?:💡\s*知识库解答|📄\s*站内原文摘录)\s*\n?/u, '').trim();

      const source = envelope.items[0];
      const footerLinks = source
        ? renderPlaceFooter(source, siteOrigin, false, '/')
        : `> 🌐 站点导航：${mdLink('访问 SCSWiki 知识库', rootUrl)}`;
      const footerSafe = source
        ? renderPlaceFooter(source, siteOrigin, true, '/')
        : '> 💡 提示：发送 **/help** 查看全部指令';

      return finalizePair(
        [heading, ...renderBodyBlocks(rest, false)],
        footerLinks,
        [heading, ...renderBodyBlocks(rest, true)],
        footerSafe,
        notices,
      );
    }
  }
}
