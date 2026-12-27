import {
  assertQqSafe,
  botCommandResponseSchema,
  quickCodeOf,
  toQqSafeText,
  QqUnsafeError,
  type BotOutputMode,
  type BotCommand,
  type BotCommandResponse,
} from '@scswiki/shared';
import { clampText } from './deadline';

export { cleanQqPlainText } from './sanitize';

export const ASK_TEXT_LIMIT = 600;
export const DEFAULT_TEXT_LIMIT = 1800;

export const blocked = '内容暂时无法在 QQ 中展示，请到 SCSWiki 站内搜索查看。';
export const helpText = [
  '📖 SCSWiki 助手指令',
  '• /docs 操作系统 — 检索课程资料',
  '• /events ICPC — 查询竞赛与活动',
  '• /guide 转专业 — 检索校园办事指南',
  '• /ask 门禁时间 — AI 知识库问答',
  '• /rank — 查看共建贡献榜（总榜：/rank all）',
  '• /me ｜ /bind 6位码 ｜ /unbind — 账号与积分',
].join('\n');

export type Item = Record<string, string | number | boolean | null>;
export type Result = {
  text: string;
  items?: Item[];
  link?: string;
  total?: number;
  degraded?: boolean;
};

export function location(path: string, title: string, origin: string) {
  const code = quickCodeOf(path);
  return {
    url: new URL(path, origin).href,
    breadcrumb: code?.breadcrumb ?? '站内搜索：' + title,
    searchCode: code ? '#' + code.code : '',
  };
}

export function linkLine(item: Item | undefined, safe: boolean) {
  if (!item) return '';
  if (!safe) return item.url ? '👉 ' + item.url : '';
  if (!item.breadcrumb) return '';
  const prettyBreadcrumb = String(item.breadcrumb).replace(/\s*(?:->|→)\s*/g, ' › ');
  const lines = ['📍 来源：' + prettyBreadcrumb];
  if (item.searchCode) lines.push('🔎 站内搜索码：' + item.searchCode);
  return lines.join('\n');
}

function safeItem(item: Item) {
  return Object.fromEntries(
    Object.entries(item)
      .filter(([k]) => !/(?:url|href|link)$/i.test(k))
      .map(([k, v]) => [k, typeof v === 'string' ? toQqSafeText(v) : v]),
  );
}

export type Reply = { envelope: BotCommandResponse; body: string };
export function serialize(envelope: BotCommandResponse): Reply {
  return {
    envelope,
    body:
      envelope.outputMode === 'qq_official_safe'
        ? assertQqSafe(envelope)
        : JSON.stringify(envelope),
  };
}

export function format(
  command: BotCommand,
  outputMode: BotOutputMode,
  requestId: string,
  result: Result,
  alerts: string[] = [],
): Reply {
  const safe = outputMode === 'qq_official_safe';
  const clean = (s: string) => (safe ? toQqSafeText(s) : s);
  const generatedAt = new Date().toISOString();
  try {
    const items = safe ? (result.items ?? []).map(safeItem) : (result.items ?? []);
    const notices = alerts.slice(0, 3).map((a) => clampText(clean(a), 60).text);
    const total = result.total ?? items.length;
    const limit = command === 'ask' ? ASK_TEXT_LIMIT : DEFAULT_TEXT_LIMIT;
    const link = clampText(clean(result.link ?? ''), limit - 3);
    const answer = clampText(
      clean(result.text),
      limit - [...link.text].length - (link.text ? 2 : 0),
    );
    const text =
      [answer.text, link.text].filter(Boolean).join('\n\n') +
      (notices.length ? '\n\n' + notices.join('\n') : '');
    const envelope = botCommandResponseSchema.parse({
      command,
      outputMode,
      text,
      items,
      meta: {
        requestId,
        generatedAt,
        total,
        truncated: link.truncated || answer.truncated || total > items.length,
        degraded: result.degraded ?? false,
        notices,
      },
    });
    return serialize(envelope);
  } catch (error) {
    if (!(error instanceof QqUnsafeError)) throw error;
    console.warn({ requestId, path: error.path, kinds: error.kinds });
    return serialize(
      botCommandResponseSchema.parse({
        command,
        outputMode,
        items: [],
        text: blocked,
        meta: { requestId, generatedAt, total: 0, truncated: false, degraded: true, notices: [] },
      }),
    );
  }
}
