export type ChatRole = 'assistant' | 'user';

export type ChatMessage = {
  role: ChatRole;
  content: string;
};

export type ModelMessage =
  | ChatMessage
  | {
      role: 'system';
      content: string;
    };

export type RagSource = {
  name: string;
  url: string;
};

export type IndexedChunk = {
  id: string;
  file: string;
  url: string;
  anchor?: string;
  title: string;
  description: string;
  category: string;
  content_type: string;
  status: string;
  sources: RagSource[];
  headingPath: string[];
  text: string;
  embedding: number[];
};

type ChunkLexicalData = {
  ancestorHeadings: string[];
  codeTokens: Set<string>;
  deepestHeadings: string[];
  docLen: number;
  headingCodeTokens: Set<string>;
  isRootTitleOnly: boolean;
  normalizedText: string;
  titleVariants: string[];
  tokenWeights: Map<string, number>;
};

export type RuntimeChunk = IndexedChunk & {
  norm: number;
  lexical?: ChunkLexicalData;
};

export type ScoredChunk = RuntimeChunk & {
  score: number;
};

export type AssistantAnswerSource = {
  title: string;
  url: string;
  content_type: string;
  status: string;
  score: number;
  headingPath: string[];
  warnings: string[];
  sources: RagSource[];
};

export type AssistantAnswer = {
  answer: string;
  sources: AssistantAnswerSource[];
  warnings: string[];
};

export type CreateAssistantAnswerInput = {
  message: string;
  history?: unknown;
};

export type CreateAssistantAnswerDeps = {
  chunks: RuntimeChunk[];
  complete(messages: ModelMessage[]): Promise<string>;
  embed(input: string): Promise<number[]>;
  maxHistoryMessages?: number;
  maxMessageChars?: number;
  minScore?: number;
  topK?: number;
};

export type PrepareAssistantGenerationDeps = Omit<CreateAssistantAnswerDeps, 'complete'>;

export type PreparedAssistantGeneration = {
  chunks: ScoredChunk[];
  earlyAnswer?: AssistantAnswer;
  modelMessages: ModelMessage[];
  sources: AssistantAnswerSource[];
  warnings: string[];
};

const defaultMaxMessageChars = 500;
const defaultMaxHistoryMessages = 4;
const defaultTopK = 4;
const defaultMinScore = 0.15;
const bm25K1 = 1.5;
const bm25B = 0.75;
const rrfK = 60;
const zhWordSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

export class AssistantInputError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'AssistantInputError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class AssistantDependencyError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 502) {
    super(message);
    this.name = 'AssistantDependencyError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export async function createAssistantAnswer(
  input: CreateAssistantAnswerInput,
  deps: CreateAssistantAnswerDeps,
): Promise<AssistantAnswer> {
  const prepared = await prepareAssistantGeneration(input, deps);

  if (prepared.earlyAnswer) {
    return prepared.earlyAnswer;
  }

  let answer: string;

  try {
    answer = sanitizeModelAnswer(await deps.complete(prepared.modelMessages));
  } catch {
    throw new AssistantDependencyError('model_unavailable', '生成模型服务暂时不可用。');
  }

  if (!answer) {
    answer = buildExtractiveFallback(prepared.chunks);
  }

  answer = ensureAnswerLinks(answer, prepared.sources);

  return {
    answer: formatAnswerWithWarnings(answer, prepared.warnings),
    sources: prepared.sources,
    warnings: prepared.warnings,
  };
}

export async function prepareAssistantGeneration(
  input: CreateAssistantAnswerInput,
  deps: PrepareAssistantGenerationDeps,
): Promise<PreparedAssistantGeneration> {
  const message = validateMessage(input.message, deps.maxMessageChars ?? defaultMaxMessageChars);
  const history = sanitizeHistory(
    input.history,
    deps.maxHistoryMessages ?? defaultMaxHistoryMessages,
  );
  const privacyReason = findPrivacyBoundaryReason(message);

  if (privacyReason) {
    return {
      chunks: [],
      earlyAnswer: {
        answer:
          `这个问题可能涉及${privacyReason}，SCSWiki 助手不能提供、猜测或整理这类信息。` +
          '请以学校或学院公开发布的正式渠道为准。',
        sources: [],
        warnings: ['隐私与内容边界：不提供真实个人联系方式、群号、学号或内部系统链接。'],
      },
      modelMessages: [],
      sources: [],
      warnings: ['隐私与内容边界：不提供真实个人联系方式、群号、学号或内部系统链接。'],
    };
  }

  let queryEmbedding: number[];

  try {
    queryEmbedding = await deps.embed(message);
  } catch {
    throw new AssistantDependencyError('embedding_unavailable', '向量检索服务暂时不可用。');
  }

  const indexEmbeddingDimensions = deps.chunks.find((chunk) => chunk.embedding.length > 0)
    ?.embedding.length;

  if (
    typeof indexEmbeddingDimensions === 'number' &&
    queryEmbedding.length !== indexEmbeddingDimensions
  ) {
    throw new AssistantDependencyError(
      'embedding_dimension_mismatch',
      `向量维度不匹配：查询向量是 ${queryEmbedding.length} 维，索引是 ${indexEmbeddingDimensions} 维。请使用同一个 embedding 模型重新生成索引。`,
      503,
    );
  }

  const chunks = selectTopChunks(queryEmbedding, deps.chunks, {
    limit: deps.topK ?? defaultTopK,
    minScore: deps.minScore ?? defaultMinScore,
    query: message,
  });

  if (chunks.length === 0) {
    return {
      chunks: [],
      earlyAnswer: {
        answer: '我在 SCSWiki 当前 Markdown 索引里没有找到足够相关的依据，暂时不能确定。',
        sources: [],
        warnings: [],
      },
      modelMessages: [],
      sources: [],
      warnings: [],
    };
  }

  const prompt = buildUserPrompt(message, chunks);
  const modelMessages: ModelMessage[] = [
    {
      role: 'system',
      content: systemPrompt,
    },
    ...history,
    {
      role: 'user',
      content: prompt,
    },
  ];
  const warnings = unique(chunks.flatMap((chunk) => buildTrustWarnings(chunk)));

  return {
    chunks,
    modelMessages,
    sources: buildAnswerSources(chunks),
    warnings,
  };
}

export function getChunkHref(chunk: Pick<IndexedChunk, 'anchor' | 'url'>) {
  const anchor = normalizeAnchor(chunk.anchor);
  return anchor ? `${chunk.url}#${anchor}` : chunk.url;
}

export function toRuntimeChunks(chunks: IndexedChunk[]): RuntimeChunk[] {
  return chunks
    .filter((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0)
    .map((chunk) => {
      const anchor = normalizeAnchor(chunk.anchor);
      const baseChunk: IndexedChunk = anchor ? { ...chunk, anchor } : omitEmptyAnchor(chunk);

      return {
        ...baseChunk,
        lexical: buildChunkLexicalData(baseChunk),
        norm: vectorNorm(baseChunk.embedding),
      };
    })
    .filter((chunk) => chunk.norm > 0);
}

export function selectTopChunks(
  queryEmbedding: number[],
  chunks: RuntimeChunk[],
  options: { limit: number; minScore: number; query?: string },
): ScoredChunk[] {
  if (chunks.length === 0 || options.limit <= 0) {
    return [];
  }

  const query = options.query?.trim() ?? '';

  if (!query) {
    return chunks
      .map((chunk) => ({
        ...chunk,
        score: cosineSimilarity(queryEmbedding, chunk.embedding, chunk.norm),
      }))
      .filter((chunk) => chunk.score >= options.minScore)
      .sort((left, right) => right.score - left.score)
      .slice(0, options.limit);
  }

  const queryTokens = unique(tokenizeLexical(query));
  const normalizedQuery = normalizeCompact(query);
  const queryCodeTokens = extractCodeTokens(query);

  const preparedChunks = chunks.map((chunk) => ({
    chunk,
    cosineScore: cosineSimilarity(queryEmbedding, chunk.embedding, chunk.norm),
    lexical: chunk.lexical ?? buildChunkLexicalData(chunk),
  }));

  const avgDocLen = Math.max(
    preparedChunks.reduce((sum, item) => sum + item.lexical.docLen, 0) / preparedChunks.length,
    1,
  );
  const documentFrequencies = new Map<string, number>();

  for (const token of queryTokens) {
    let df = 0;

    for (const item of preparedChunks) {
      if ((item.lexical.tokenWeights.get(token) ?? 0) > 0) {
        df += 1;
      }
    }

    if (df > 0) {
      documentFrequencies.set(token, df);
    }
  }

  const scoredCandidates = preparedChunks
    .map((item) => {
      let bm25Score = 0;

      for (const token of queryTokens) {
        const tf = item.lexical.tokenWeights.get(token) ?? 0;

        if (tf <= 0) {
          continue;
        }

        const df = documentFrequencies.get(token) ?? 0;

        if (df <= 0) {
          continue;
        }

        const idf = Math.log(1 + (preparedChunks.length - df + 0.5) / (df + 0.5));
        const denom = tf + bm25K1 * (1 - bm25B + bm25B * (item.lexical.docLen / avgDocLen));
        bm25Score += idf * ((tf * (bm25K1 + 1)) / denom);
      }

      const exactBonus = computeExactMatchBonus(item.lexical, normalizedQuery, queryCodeTokens);
      const lexicalScore = bm25Score + exactBonus;

      return {
        bm25Score,
        chunk: item.chunk,
        cosineScore: item.cosineScore,
        exactBonus,
        lexicalScore,
      };
    })
    .filter((item) => item.cosineScore >= options.minScore || item.lexicalScore > 0);

  if (scoredCandidates.length === 0) {
    return [];
  }

  const denseRanks = new Map<RuntimeChunk, number>();
  scoredCandidates
    .filter((item) => item.cosineScore > 0)
    .sort((left, right) => right.cosineScore - left.cosineScore)
    .forEach((item, index) => {
      denseRanks.set(item.chunk, index + 1);
    });

  const lexicalRanks = new Map<RuntimeChunk, number>();
  scoredCandidates
    .filter((item) => item.lexicalScore > 0)
    .sort(
      (left, right) =>
        right.bm25Score - left.bm25Score ||
        right.exactBonus - left.exactBonus ||
        right.cosineScore - left.cosineScore,
    )
    .forEach((item, index) => {
      lexicalRanks.set(item.chunk, index + 1);
    });

  return scoredCandidates
    .map((item) => {
      const denseRank = denseRanks.get(item.chunk);
      const lexicalRank = lexicalRanks.get(item.chunk);
      const denseRrf = denseRank ? 1 / (rrfK + denseRank) : 0;
      const lexicalRrf = lexicalRank ? 1 / (rrfK + lexicalRank) : 0;

      return {
        bm25Score: item.bm25Score,
        chunk: item.chunk,
        cosineScore: item.cosineScore,
        exactBonus: item.exactBonus,
        score: denseRrf + lexicalRrf + item.exactBonus,
      };
    })
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.exactBonus - left.exactBonus ||
        right.bm25Score - left.bm25Score ||
        right.cosineScore - left.cosineScore,
    )
    .slice(0, options.limit)
    .map((item) => ({
      ...item.chunk,
      score: item.score,
    }));
}

export function cosineSimilarity(left: number[], right: number[], rightNorm = vectorNorm(right)) {
  if (left.length === 0 || right.length === 0 || left.length !== right.length) {
    return 0;
  }

  const leftNorm = vectorNorm(left);

  if (leftNorm === 0 || rightNorm === 0) {
    return 0;
  }

  let dot = 0;

  for (let index = 0; index < left.length; index += 1) {
    dot += left[index] * right[index];
  }

  return dot / (leftNorm * rightNorm);
}

export function buildTrustWarnings(chunk: Pick<IndexedChunk, 'content_type' | 'status'>) {
  const warnings: string[] = [];

  if (chunk.content_type === 'experience') {
    warnings.push('引用了学生经验内容，不应视为学校正式规定');
  }

  if (chunk.status === 'needs-review') {
    warnings.push('引用了待核验页面，关键信息需要结合公开来源确认');
  }

  if (chunk.status === 'draft') {
    warnings.push('引用了草稿页面，内容可能尚未完成');
  }

  if (chunk.status === 'archived' || chunk.content_type === 'archived') {
    warnings.push('引用了归档内容，不应作为当前依据');
  }

  return warnings;
}

export function findPrivacyBoundaryReason(message: string) {
  const normalized = message.replace(/\s+/g, '');
  const patterns: Array<[RegExp, string]> = [
    [
      /(手机号|手机号码|电话号码|联系方式|微信号|QQ号|群号|学号|身份证号)/i,
      '个人联系方式或身份信息',
    ],
    [/(内部系统链接|内网链接|教务系统链接|后台地址|登录地址)/i, '内部系统链接'],
    [/(老师|教师|辅导员|同学|学生).{0,8}(电话|微信|QQ|手机号|联系方式)/i, '个人联系方式'],
    [
      /(官方群|QQ群|微信群).{0,10}(多少|是什么|是啥|给我|发我|加入|号码|号)/i,
      '群号或非公开联系方式',
    ],
  ];

  return patterns.find(([pattern]) => pattern.test(normalized))?.[1] ?? null;
}

export function buildUserPrompt(message: string, chunks: ScoredChunk[]) {
  const context = chunks
    .map((chunk, index) => {
      const href = getChunkHref(chunk);
      const linkLabel = formatLinkLabel({
        headingPath: chunk.headingPath,
        title: chunk.title,
        url: href,
      });
      const heading = chunk.headingPath.length > 0 ? chunk.headingPath.join(' / ') : chunk.title;
      const sourceText =
        chunk.sources.length > 0
          ? chunk.sources.map((source) => `${source.name} ${source.url}`).join('；')
          : '无公开来源记录';
      const warnings = buildTrustWarnings(chunk);
      const warningText = warnings.length > 0 ? warnings.join('；') : '无额外提醒';

      return [
        `【${index + 1}】${chunk.title}`,
        `页面链接：${href}`,
        `参考链接：[${linkLabel}](${href})`,
        `位置：${heading}`,
        `内容类型：${chunk.content_type}`,
        `页面状态：${chunk.status}`,
        `来源记录：${sourceText}`,
        `可信度提醒：${warningText}`,
        '摘录：',
        chunk.text,
      ].join('\n');
    })
    .join('\n\n---\n\n');

  return [
    '请只根据下面的【检索资料】简洁回答用户问题，优先使用简短要点，不要寒暄或铺垫。',
    '如果资料不足以回答，请直接说明 SCSWiki 当前没有足够依据，不要编造。',
    '请在回答正文或结尾直接复用下方「参考链接」中的 Markdown 链接，或使用具体页面名、小节名、教师名、课程名作为链接文字；只能使用「页面链接」中的精确路径，不要自造 URL，也不要输出占位词。',
    '不要提供真实个人联系方式、群号、学号或内部系统链接。',
    '',
    '【检索资料】',
    context,
    '',
    '【用户问题】',
    message,
  ].join('\n');
}

export function sanitizeHistory(history: unknown, maxHistoryMessages = defaultMaxHistoryMessages) {
  if (!Array.isArray(history)) {
    return [];
  }

  return history
    .filter((message): message is ChatMessage => {
      if (!message || typeof message !== 'object') {
        return false;
      }

      const role = Reflect.get(message, 'role');
      const content = Reflect.get(message, 'content');
      return (role === 'assistant' || role === 'user') && typeof content === 'string';
    })
    .slice(-maxHistoryMessages)
    .map((message) => ({
      role: message.role,
      content: message.content.slice(0, 800),
    }));
}

export function buildAnswerSources(chunks: ScoredChunk[]) {
  const sourcesByBaseUrl = new Map<string, { rawScore: number; source: AssistantAnswerSource }>();

  for (const chunk of chunks) {
    const baseUrl = stripUrlHash(chunk.url);
    const existing = sourcesByBaseUrl.get(baseUrl);

    if (existing && existing.rawScore >= chunk.score) {
      continue;
    }

    sourcesByBaseUrl.set(baseUrl, {
      rawScore: chunk.score,
      source: {
        title: chunk.title,
        url: getChunkHref(chunk),
        content_type: chunk.content_type,
        status: chunk.status,
        score: Number(chunk.score.toFixed(3)),
        headingPath: chunk.headingPath,
        warnings: buildTrustWarnings(chunk),
        sources: chunk.sources,
      },
    });
  }

  return [...sourcesByBaseUrl.values()]
    .sort((left, right) => right.rawScore - left.rawScore)
    .map((entry) => entry.source);
}

export function ensureAnswerLinks(answer: string, sources: AssistantAnswerSource[]) {
  if (!answer.trim() || sources.length === 0) {
    return answer;
  }

  const retrievedBaseUrls = new Set(sources.map((source) => normalizeBaseUrlForMatch(source.url)));

  if (hasRetrievedPageLink(answer, retrievedBaseUrls)) {
    return answer;
  }

  const links = sources.slice(0, 4).map((source) => {
    const label = formatLinkLabel(source);
    return `[${label}](${source.url})`;
  });

  if (links.length === 0) {
    return answer;
  }

  const separator = answer.endsWith('\n\n') ? '' : answer.endsWith('\n') ? '\n' : '\n\n';
  return `${answer}${separator}相关页面：${links.join('、')}`;
}

function validateMessage(message: unknown, maxChars: number) {
  if (typeof message !== 'string') {
    throw new AssistantInputError('invalid_message', 'message must be a string.');
  }

  const trimmed = message.trim();

  if (!trimmed) {
    throw new AssistantInputError('empty_message', 'message cannot be empty.');
  }

  if (trimmed.length > maxChars) {
    throw new AssistantInputError('message_too_long', `message cannot exceed ${maxChars} chars.`);
  }

  return trimmed;
}

export function sanitizeModelAnswer(answer: string) {
  return answer
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .trim();
}

export function formatAnswerWithWarnings(answer: string, warnings: string[]) {
  if (warnings.length === 0) {
    return answer;
  }

  return `可信度提醒：${warnings.join('；')}\n\n${answer}`;
}

export function buildExtractiveFallback(chunks: ScoredChunk[]) {
  if (chunks.length === 0) {
    return '模型暂时没有返回最终答案，请稍后再试。';
  }

  const excerpts: string[] = [];
  let totalLength = 0;

  for (const chunk of chunks.slice(0, 3)) {
    const dedupedHeadings =
      chunk.headingPath[0] === chunk.title ? chunk.headingPath.slice(1) : chunk.headingPath;
    const heading = [chunk.title, ...dedupedHeadings].filter(Boolean).join(' / ');
    const text = chunk.text.trim();
    const next = `### [${heading}](${getChunkHref(chunk)})\n\n${text}`;

    if (totalLength + next.length > 2600 && excerpts.length > 0) {
      break;
    }

    excerpts.push(next);
    totalLength += next.length;
  }

  return [
    '模型暂时没有返回最终答案。我先给出 SCSWiki 中最相关的原文摘录供你参考：',
    '',
    excerpts.join('\n\n---\n\n'),
    '',
    '请结合下方来源页面继续核对完整上下文。',
  ].join('\n');
}

function buildChunkLexicalData(chunk: IndexedChunk): ChunkLexicalData {
  const titleVariants = buildMatchVariants(chunk.title);
  const rawDeepestHeading = chunk.headingPath.at(-1) ?? '';
  const deepestHeadings = buildMatchVariants(rawDeepestHeading);
  const normalizedTitle = normalizeCompact(chunk.title);
  const isRootTitleOnly =
    chunk.headingPath.length === 1 && normalizeCompact(rawDeepestHeading) === normalizedTitle;
  const titleSet = new Set(titleVariants);
  const ancestorHeadings = unique(
    chunk.headingPath
      .slice(0, -1)
      .flatMap((heading) => buildMatchVariants(heading))
      .filter((heading) => !titleSet.has(heading)),
  );
  const tokenWeights = new Map<string, number>();

  addWeightedTokens(tokenWeights, tokenizeLexical(chunk.title), 2);
  chunk.headingPath.forEach((heading, index) => {
    if (index === 0 && heading === chunk.title) {
      return;
    }

    const weight = index === chunk.headingPath.length - 1 ? 4 : 2;
    addWeightedTokens(tokenWeights, tokenizeLexical(heading), weight);
  });
  addWeightedTokens(tokenWeights, tokenizeLexical(chunk.description), 1);
  addWeightedTokens(tokenWeights, tokenizeLexical(chunk.text), 1);

  let docLen = 0;

  for (const weight of tokenWeights.values()) {
    docLen += weight;
  }

  const headingCodeTokens = new Set([
    ...extractCodeTokens(chunk.title),
    ...chunk.headingPath.flatMap((heading) => extractCodeTokens(heading)),
  ]);
  const codeTokens = new Set([...headingCodeTokens, ...extractCodeTokens(chunk.text)]);

  return {
    ancestorHeadings,
    codeTokens,
    deepestHeadings,
    docLen: Math.max(docLen, 1),
    headingCodeTokens,
    isRootTitleOnly,
    normalizedText: normalizeCompact(chunk.text),
    titleVariants,
    tokenWeights,
  };
}

function computeExactMatchBonus(
  lexical: ChunkLexicalData,
  normalizedQuery: string,
  queryCodeTokens: string[],
) {
  if (normalizedQuery.length < 2) {
    return 0;
  }

  let bonus = 0;

  if (!lexical.isRootTitleOnly && lexical.deepestHeadings.length > 0) {
    if (lexical.deepestHeadings.some((heading) => heading === normalizedQuery)) {
      bonus += 0.05;
    } else if (
      lexical.deepestHeadings.some(
        (heading) => normalizedQuery.includes(heading) || heading.includes(normalizedQuery),
      )
    ) {
      bonus += 0.035;
    }
  }

  let ancestorMatches = 0;

  for (const heading of lexical.ancestorHeadings) {
    if (normalizedQuery.includes(heading) || heading.includes(normalizedQuery)) {
      ancestorMatches += 1;
    }
  }

  bonus += Math.min(ancestorMatches, 2) * 0.012;

  if (lexical.titleVariants.some((title) => title === normalizedQuery)) {
    bonus += 0.035;
  } else if (
    lexical.titleVariants.some(
      (title) => normalizedQuery.includes(title) || title.includes(normalizedQuery),
    )
  ) {
    bonus += 0.008;
  }

  if (lexical.normalizedText.includes(normalizedQuery)) {
    bonus += 0.015;
  }

  if (queryCodeTokens.length > 0) {
    let headingCodeMatched = false;
    let bodyCodeMatched = false;

    for (const token of queryCodeTokens) {
      if (lexical.headingCodeTokens.has(token)) {
        headingCodeMatched = true;
      } else if (lexical.codeTokens.has(token)) {
        bodyCodeMatched = true;
      }
    }

    if (headingCodeMatched) {
      bonus += 0.025;
    } else if (bodyCodeMatched) {
      bonus += 0.015;
    }
  }

  return bonus;
}

function tokenizeLexical(text: string) {
  const tokens: string[] = [];
  const lower = text.toLowerCase();

  for (const part of zhWordSegmenter.segment(lower)) {
    if (!part.isWordLike) {
      continue;
    }

    const segment = part.segment.trim();

    if (segment.length < 2) {
      continue;
    }

    const hasHan = /\p{Script=Han}/u.test(segment);

    if (hasHan && (segment.length >= 3 || /[a-z0-9]/.test(segment))) {
      tokens.push(segment);
    }
  }

  const hanRuns = lower.match(/\p{Script=Han}+/gu) ?? [];

  for (const run of hanRuns) {
    if (run.length < 2) {
      continue;
    }

    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.push(run.slice(index, index + 2));
    }
  }

  const asciiRuns = lower.match(/[a-z0-9]{2,}/g) ?? [];

  for (const token of asciiRuns) {
    tokens.push(token);
  }

  return tokens;
}

function extractCodeTokens(text: string) {
  const matches = text.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [];
  return unique(
    matches.filter(
      (token) =>
        !/^(?:19|20)\d{2}$/.test(token) &&
        (/^[a-z]+\d+[a-z\d]*$/.test(token) || /^\d{3,}[a-z\d]*$/.test(token)),
    ),
  );
}

function addWeightedTokens(target: Map<string, number>, tokens: string[], weight: number) {
  for (const token of tokens) {
    target.set(token, (target.get(token) ?? 0) + weight);
  }
}

function buildMatchVariants(text: string) {
  const stripped = text.replace(/[（(][^）)]*[）)]/g, '').trim();
  return unique([normalizeCompact(text), normalizeCompact(stripped)].filter((v) => v.length >= 2));
}

function normalizeCompact(text: string) {
  return text
    .toLowerCase()
    .replace(/[\s\-_·•—–.,，。、：:；;！？!?()（）[\]【】《》“”"'/\\|]+/g, '');
}

function normalizeAnchor(anchor: string | undefined) {
  if (typeof anchor !== 'string') {
    return undefined;
  }

  const cleaned = anchor.trim().replace(/^#+/, '');
  return cleaned || undefined;
}

function omitEmptyAnchor(chunk: IndexedChunk): IndexedChunk {
  if (!('anchor' in chunk)) {
    return chunk;
  }

  const { anchor: _unused, ...rest } = chunk;
  return rest;
}

function stripUrlHash(url: string) {
  const hashIndex = url.indexOf('#');
  return hashIndex === -1 ? url : url.slice(0, hashIndex);
}

function normalizeBaseUrlForMatch(url: string) {
  const base = stripUrlHash(url).split('?')[0].trim();

  if (base.length > 1 && base.endsWith('/')) {
    return base.slice(0, -1);
  }

  return base;
}

function hasRetrievedPageLink(answer: string, retrievedBaseUrls: Set<string>) {
  const linkPattern = /\[[^\]]+\]\(\s*(\/(?!\/)[^)\s]+)(?:\s+[^)]*)?\)/g;

  for (const match of answer.matchAll(linkPattern)) {
    const href = match[1];

    if (href && retrievedBaseUrls.has(normalizeBaseUrlForMatch(href))) {
      return true;
    }
  }

  return false;
}

function formatLinkLabel(target: { headingPath: string[]; title: string; url: string }) {
  const leafHeading = target.headingPath.at(-1)?.trim();
  const hasAnchor = target.url.includes('#');
  const rawLabel =
    hasAnchor && leafHeading && leafHeading !== target.title
      ? `${target.title} · ${leafHeading}`
      : target.title;

  return rawLabel.replace(/[[\]]/g, '');
}

function vectorNorm(vector: number[]) {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

function unique(values: string[]) {
  return [...new Set(values)];
}

const systemPrompt = [
  '你是 SCSWiki 的公开智能助手，面向西华师范大学计算机学院学生。',
  '你必须优先保护内容可信度、隐私和可维护性。',
  '只根据本轮检索资料回答；资料不足时直接说不确定，不要编造。',
  '回答简洁直接，优先用简短要点列出关键信息，不要写客套话或冗余铺垫。',
  '在回答正文或结尾直接附带可点击的 Markdown 链接，优先直接复用【检索资料】中给出的「参考链接」，或以真实的页面、小节、教师、课程名称作为链接文字；链接目标只能逐字使用「页面链接」中的路径，禁止编造链接或输出占位词。',
  '学校政策、人员、联系方式、课程规则、办事流程等高风险内容必须保持谨慎。',
  '遇到学生经验、待核验、草稿或归档内容，要明确说明可信度边界。',
  '不要输出真实个人联系方式、群号、学号、手机号、内部系统链接或隐私信息。',
  '使用简体中文，语气直接、准确、面向学生。',
].join('\n');
