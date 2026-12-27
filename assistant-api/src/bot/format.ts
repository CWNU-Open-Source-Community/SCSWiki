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

export const blocked = '内容暂时无法在 QQ 中展示，请到 SCSWiki 站内搜索查看。';
export const helpText =
  'SCSWiki 助手\n/docs 操作系统\n/events ICPC\n/guide 转专业\n/ask 死锁的必要条件\n/rank ｜ /me ｜ /bind 6位码';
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
  return (
    '📍 站内直达：' + item.breadcrumb + (item.searchCode ? `（站内搜索码 ${item.searchCode}）` : '')
  );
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
    const limit = command === 'ask' ? 180 : 1800;
    const link = clampText(clean(result.link ?? ''), limit - 2);
    const answer = clampText(
      clean(result.text),
      limit - [...link.text].length - (link.text ? 1 : 0),
    );
    const text =
      [answer.text, link.text].filter(Boolean).join('\n') +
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
