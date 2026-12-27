import { ROUTES, catalogSearchQuerySchema, catalogSearchResponseSchema } from '@scswiki/shared';
import { type Api, CliError } from '../core/api';
import type { Flags } from './index';

export async function search(api: Api, flags: Flags, q: string) {
  const parsed = catalogSearchQuerySchema.safeParse({ q, kind: flags.kind, limit: flags.limit });
  if (!parsed.success) throw new CliError('usage', '请检查关键词、搜索类型和条数（1–20）。', 2);
  const data = await api.request(ROUTES.catalogSearch, catalogSearchResponseSchema, {
    query: parsed.data,
  });
  const text = data.items.map((item) => `${item.code}  ${item.title}  ${item.path}\n`).join('');
  return {
    data,
    text: text + `共 ${data.total} 条${data.degraded ? '（暂未加载全文索引）' : ''}。\n`,
  };
}
