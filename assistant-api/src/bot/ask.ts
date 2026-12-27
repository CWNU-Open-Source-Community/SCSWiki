import type { Context } from '../context';
import { fail } from '../http/errors';
import {
  buildTrustWarnings,
  findPrivacyBoundaryReason,
  prepareAssistantGeneration,
  selectTopChunks,
  type ModelMessage,
  type RuntimeChunk,
  type ScoredChunk,
} from '../rag';
import { withDeadline } from './deadline';
import { location, linkLine, type Result } from './format';
import { cleanQqPlainText } from './sanitize';

export const BOT_ASK_BUDGET_MS = 16_000;
export const BOT_GENERATION_BUDGET_MS = 15_000;
export const BOT_EMBED_TIMEOUT_MS = 2_500;
export const BOT_ASK_MAX_TOKENS = 360;
const BOT_TOP_K = 3;
const BOT_MAX_CHUNKS_PER_PAGE = 3;
const BOT_MAX_CHUNK_CHARS = 850;

export const botNoBasisText =
  '🔎 暂未在 SCSWiki 找到相关记录\n你可以换个具体关键词再试（如：/ask 转专业条件），或到 scswiki 站内提交补充词条赢取贡献值！';

const botSystemPrompt = [
  '你是 SCSWiki（西华师范大学计算机学院知识库）的 QQ 群智能助手。',
  '只根据【检索资料】直接、准确地回答用户问题；资料不足以确定时直说暂未找到明确依据，绝不编造。',
  '回复格式要求：',
  '• 全文控制在 240 个汉字以内，只输出纯文本，语句必须完整收尾，绝不在半句处截断。',
  '• 严禁使用任何 Markdown 语法（不要 # 标题、不要 **加粗**、不要 `代码框`、不要 [链接](url)、不要表格）、严禁使用 LaTeX 公式（不要 $...$ 或 \\sim 等指令）、严禁输出任何网址或域名。',
  '• 若只是列举多个简短名称（如课程名、实训名、奖项名超过 4 个），请按类别合并成 2—4 行紧凑展示，同类名称之间用顿号「、」分隔（例如：• 技能实训：Web前端设计、程序设计技能 I/II、实用网络技术）；仅在每项都带有具体时间、条件或步骤说明时才每项一行（最多不超过 5 行），每行以「• 」开头。',
  '• 若涉及学生经验或待核验内容，简短提醒以学校正式通知为准；绝不提供个人联系方式、群号、学号或内部系统地址。',
].join('\n');

export type AskBudgetOptions = {
  embedTimeoutMs?: number;
  generationBudgetMs?: number;
  totalBudgetMs?: number;
};

function stripLeadingHeader(text: string): string {
  return text.replace(/^(?:💡\s*知识库解答|📄\s*站内原文摘录)\s*\n?/u, '').trim();
}

function formatAiAnswer(raw: string): string {
  const cleaned = stripLeadingHeader(cleanQqPlainText(raw));
  return cleaned ? `💡 知识库解答\n${cleaned}` : '';
}

function buildBotMessages(question: string, chunks: ScoredChunk[]): ModelMessage[] {
  const context = chunks
    .map((chunk, index) => {
      const heading = chunk.headingPath.length > 0 ? chunk.headingPath.join(' › ') : chunk.title;
      const warnings = buildTrustWarnings(chunk);
      const warningNote = warnings.length > 0 ? `（提醒：${warnings.join('；')}）` : '';
      const snippet = cleanQqPlainText(chunk.text).slice(0, BOT_MAX_CHUNK_CHARS);
      return `【资料 ${index + 1}】${chunk.title} › ${heading}${warningNote}\n${snippet}`;
    })
    .join('\n\n');

  return [
    { role: 'system', content: botSystemPrompt },
    {
      role: 'user',
      content: `请根据以下检索资料回答问题。\n\n【检索资料】\n${context}\n\n【用户问题】\n${question}`,
    },
  ];
}

export function buildBotExtract(chunks: RuntimeChunk[]) {
  const text = chunks[0]?.text.trim() ?? '';
  const body = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : text;
  const extract = cleanQqPlainText(body);
  return extract ? `📄 站内原文摘录\n${extract}` : botNoBasisText;
}

export async function ask(
  ctx: Context,
  question: string,
  safe: boolean,
  start: number,
  parent?: AbortSignal,
  options?: AskBudgetOptions,
): Promise<Result> {
  const { assistant } = ctx;
  if (!assistant.consumeDailyCap(Date.now())) fail('rate_limited', undefined, undefined, 60);
  const totalBudgetMs =
    options?.totalBudgetMs ?? assistant.botTimeouts?.totalBudgetMs ?? BOT_ASK_BUDGET_MS;
  const generationBudgetMs =
    options?.generationBudgetMs ??
    assistant.botTimeouts?.generationBudgetMs ??
    BOT_GENERATION_BUDGET_MS;
  const embedTimeoutMs =
    options?.embedTimeoutMs ?? assistant.botTimeouts?.embedTimeoutMs ?? BOT_EMBED_TIMEOUT_MS;

  const left = (budget: number) => budget - (Date.now() - start);
  let fallback: Result = { text: buildBotExtract([]), degraded: true };
  const result = (text: string, chunks: RuntimeChunk[], degraded: boolean): Result => {
    const items = chunks.slice(0, 1).map((c) => {
      const path = new URL(c.url, ctx.env.siteOrigin).pathname.replace(/\.html$/, '');
      return { title: c.title, ...location(path, c.title, ctx.env.siteOrigin) };
    });
    return { text, items, degraded, link: linkLine(items[0], safe) };
  };
  return withDeadline(
    left(totalBudgetMs),
    async (signal) => {
      await assistant.reloadIndexIfChanged();
      const chunks = assistant.effectiveChunks();
      if (!chunks.length) fail('index_unavailable');
      if (findPrivacyBoundaryReason(question)) {
        const prepared = await prepareAssistantGeneration(
          { message: question },
          { chunks, embed: async () => [] },
        );
        return {
          text: `🛡️ 隐私与安全提醒\n${cleanQqPlainText(prepared.earlyAnswer!.answer)}`,
        };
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
            topK: BOT_TOP_K,
            maxChunksPerPage: BOT_MAX_CHUNKS_PER_PAGE,
            embed: (q) =>
              withDeadline(
                Math.min(left(totalBudgetMs), embedTimeoutMs),
                (s) => assistant.botEmbed(q, s),
                signal,
              ).catch((error) => {
                embeddingFailed = true;
                throw error;
              }),
          },
        );
        if (
          embeddingFailed ||
          retrieval.earlyAnswer ||
          signal.aborted ||
          left(generationBudgetMs) <= 0
        )
          return fallback;
        const botMessages = buildBotMessages(question, retrieval.chunks);
        const answer = await withDeadline(
          left(generationBudgetMs),
          (s) =>
            assistant.botComplete(
              botMessages,
              s,
              (delta) => {
                partial += delta;
              },
              BOT_ASK_MAX_TOKENS,
            ),
          signal,
        ).catch(() => {
          const cut = stripLeadingHeader(
            cleanQqPlainText(partial.match(/^[\s\S]*[。！？.!?]/u)?.[0] ?? ''),
          );
          if ([...cut].length >= 40) return result(`💡 知识库解答\n${cut}`, retrieval.chunks, true);
          return fallback;
        });
        if (typeof answer !== 'string') return answer;
        const formatted = formatAiAnswer(answer);
        return formatted ? result(formatted, retrieval.chunks, false) : fallback;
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
