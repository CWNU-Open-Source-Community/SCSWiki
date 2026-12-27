import type { Context } from '../context';
import { fail } from '../http/errors';
import {
  findPrivacyBoundaryReason,
  prepareAssistantGeneration,
  selectTopChunks,
  type RuntimeChunk,
} from '../rag';
import { location, linkLine, type Result } from './format';
import { withDeadline } from './deadline';

function plain(text: string) {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+|www\.\S+|<[^>]*>/gi, '')
    .replace(/[#*_\x60~>|]/g, '')
    .replace(/\s+/gu, ' ')
    .trim();
}
export function buildBotExtract(chunks: RuntimeChunk[]) {
  const text = chunks[0]?.text.trim() ?? '';
  const extract = plain(text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : text);
  return extract ? '站内摘录：' + extract : 'SCSWiki 暂时没有找到相关依据，换个关键词试试？';
}

export async function ask(
  ctx: Context,
  question: string,
  safe: boolean,
  start: number,
  parent?: AbortSignal,
): Promise<Result> {
  const { assistant } = ctx;
  if (!assistant.consumeDailyCap(Date.now())) fail('rate_limited', undefined, undefined, 60);
  const left = (budget: number) => budget - (Date.now() - start);
  let fallback: Result = { text: buildBotExtract([]), degraded: true };
  const result = (text: string, chunks: RuntimeChunk[], degraded: boolean) => {
    const items = chunks.slice(0, 1).map((c) => {
      const path = new URL(c.url, ctx.env.siteOrigin).pathname.replace(/\.html$/, '');
      return { title: c.title, ...location(path, c.title, ctx.env.siteOrigin) };
    });
    return { text, items, degraded, link: linkLine(items[0], safe) };
  };
  return withDeadline(
    left(3300),
    async (signal) => {
      await assistant.reloadIndexIfChanged();
      const chunks = assistant.effectiveChunks();
      if (!chunks.length) fail('index_unavailable');
      if (findPrivacyBoundaryReason(question)) {
        const prepared = await prepareAssistantGeneration(
          { message: question },
          { chunks, embed: async () => [] },
        );
        return { text: prepared.earlyAnswer!.answer };
      }
      const lexical = selectTopChunks([], chunks, { limit: 1, minScore: 0.25, query: question });
      fallback = result(buildBotExtract(lexical), lexical, true);
      let partial = '',
        embeddingFailed = false;
      try {
        const retrieval = await prepareAssistantGeneration(
          { message: question },
          {
            chunks,
            embed: (q) =>
              withDeadline(Math.min(left(950), 700), (s) => assistant.botEmbed(q, s), signal).catch(
                (error) => {
                  embeddingFailed = true;
                  throw error;
                },
              ),
          },
        );
        if (embeddingFailed || retrieval.earlyAnswer || signal.aborted || left(3000) <= 0)
          return fallback;
        retrieval.modelMessages.push({
          role: 'system',
          content: '用不超过 120 个汉字的纯文本回答，不要使用 Markdown、链接或表格。',
        });
        const answer = await withDeadline(
          left(3000),
          (s) =>
            assistant.botComplete(retrieval.modelMessages, s, (delta) => {
              partial += delta;
            }),
          signal,
        ).catch(() => {
          const cut = plain(partial.match(/^[\s\S]*[。！？.!?]/u)?.[0] ?? '');
          if ([...cut].length >= 40) return result(cut, retrieval.chunks, true);
          return fallback;
        });
        if (typeof answer !== 'string') return answer;
        return plain(answer) ? result(plain(answer), retrieval.chunks, false) : fallback;
      } catch {
        return fallback;
      }
    },
    parent,
  ).catch((error) => {
    if (error instanceof Error && 'code' in error && error.code === 'index_unavailable')
      throw error;
    return fallback;
  });
}
