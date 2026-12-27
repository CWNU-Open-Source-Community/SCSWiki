import { isMaterialCdnHref } from '@scswiki/shared/material-cdn';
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
  maxChunksPerPage?: number;
  maxHistoryMessages?: number;
  maxMessageChars?: number;
  minScore?: number;
  topK?: number;
};

export type PrepareAssistantGenerationDeps = Omit<CreateAssistantAnswerDeps, 'complete'>;

export type AllowedAnswerLinks = {
  externalUrls: Set<string>;
  internalBaseUrls: Set<string>;
  internalExactPaths: Set<string>;
};

export type PreparedAssistantGeneration = {
  allowedLinks: AllowedAnswerLinks;
  chunks: ScoredChunk[];
  earlyAnswer?: AssistantAnswer;
  modelMessages: ModelMessage[];
  retrievalQuery: string;
  sources: AssistantAnswerSource[];
  warnings: string[];
};

export type ExtractiveFallbackOptions = {
  reason?: 'empty_answer' | 'model_unavailable';
};

const defaultMaxMessageChars = 500;
const defaultMaxHistoryMessages = 4;
const defaultTopK = 4;
const defaultMaxChunksPerPage = 2;
const defaultMinScore = 0.15;
const defaultSemanticOnlyMinScore = 0.42;
const bm25K1 = 1.5;
const bm25B = 0.75;
const rrfK = 60;
const singleTopRrfStep = 1 / (rrfK + 1) - 1 / (rrfK + 2);
const embeddingFallbackWarning = '向量检索暂时不可用，当前基于关键词检索回答';
const modelFallbackWarning = '生成模型服务暂时不可用，已降级展示站内原文摘录';
const privacyWarningText = '隐私与内容边界：不提供真实个人联系方式、群号、学号或内部系统链接。';
const zhWordSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

const queryStopPhrasesPattern =
  /请问|想问一下|想问|问一下|想知道|帮我|告诉我|介绍一下|了解一下|今天|明天|昨天|现在|最近|目前|附近|怎么样|怎么|如何|是什么|是啥|什么时候|什么|哪个|哪些|哪里|在哪儿|在哪|多少|为什么|能不能|可不可以|有没有|是不是|是否|推荐|一部|一个|一些|一下|大概|一般/g;
const queryParticlesPattern = /[的了吗呢吧啊呀哦嘛谁]/g;

const benignWeChatTechPattern =
  /微信小程序|微信公众号|微信公众平台|微信支付|微信开放平台|微信开发者工具|微信扫码|微信绑定|企业微信/gi;
const residentIdLiteralPattern =
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/;
const publicOfficePattern =
  /学院办公室|学生工作办公室|学工办|党政办|教务处|学生处|学生工作处|学生工作部|招生办|就业处|保卫处|后勤|图书馆|财务处|资助中心|心理咨询|心理中心|校医院|医院|团委|教研室办公室|综合办/;
const technicalStudentIdPattern =
  /字段|数据类型|类型|数据库|表结构|主键|外键|索引|存储|变量|正则|校验|验证|格式|位数|长度|组成|编码|字符|字符串|整型|varchar|char|int|bigint|sql/i;
const proceduralIdQuestionPattern =
  /需要.{0,8}(?:学号|身份证)|(?:携带|带上|提供|填写|输入|使用|绑定|激活).{0,8}(?:学号|身份证)|(?:补办|办理|考试|考核|报到|登录|注册|选课|认证).{0,12}(?:学号|身份证)|(?:学号|身份证).{0,10}(?:怎么填|忘记|忘了|丢了|遗失|补办|什么时候发|怎么查自己)/;
const personTargetPattern =
  /(?:[一-龥]{1,3})?(?:老师|教师|导师|辅导员|班主任|书记|院长|主任|教授|博士|同学|学长|学姐|学弟|学妹|室友|校友|某人|某某)/;
const privateContactTermPattern =
  /手机号|手机号码|手机|电话号码|私人电话|私人号码|电话|微信号|微信|qq号|qq|私人邮箱|个人邮箱|家庭住址|住址|联系方式/i;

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

  let answer = '';
  let modelDegraded = false;

  try {
    const rawModelAnswer = await deps.complete(prepared.modelMessages);
    answer = sanitizeAnswerMarkdown(sanitizeModelAnswer(rawModelAnswer), prepared.allowedLinks);
  } catch {
    modelDegraded = true;
  }

  const warnings = modelDegraded
    ? unique([modelFallbackWarning, ...prepared.warnings])
    : prepared.warnings;

  if (!answer.trim()) {
    answer = buildExtractiveFallback(prepared.chunks, {
      reason: modelDegraded ? 'model_unavailable' : 'empty_answer',
    });
  }

  answer = sanitizeAnswerMarkdown(answer, prepared.allowedLinks);
  answer = ensureAnswerLinks(answer, prepared.sources);

  return {
    answer: formatAnswerWithWarnings(answer, warnings),
    sources: prepared.sources,
    warnings,
  };
}

export async function prepareAssistantGeneration(
  input: CreateAssistantAnswerInput,
  deps: PrepareAssistantGenerationDeps,
): Promise<PreparedAssistantGeneration> {
  const emptyAllowedLinks = buildAllowedAnswerLinks([], []);
  const message = validateMessage(input.message, deps.maxMessageChars ?? defaultMaxMessageChars);
  const history = sanitizeHistory(
    input.history,
    deps.maxHistoryMessages ?? defaultMaxHistoryMessages,
  );
  const privacyReason = findPrivacyBoundaryReason(message);

  if (privacyReason) {
    return {
      allowedLinks: emptyAllowedLinks,
      chunks: [],
      earlyAnswer: {
        answer:
          `这个问题可能涉及${privacyReason}，SCSWiki 助手不能提供、猜测或整理这类信息。` +
          '请以学校或学院公开发布的正式渠道为准。',
        sources: [],
        warnings: [privacyWarningText],
      },
      modelMessages: [],
      retrievalQuery: message,
      sources: [],
      warnings: [privacyWarningText],
    };
  }

  const retrievalQuery = buildRetrievalQuery(message, history);
  let queryEmbedding: number[] = [];
  let embeddingDegraded = false;

  try {
    queryEmbedding = await deps.embed(retrievalQuery);
  } catch {
    embeddingDegraded = true;
    queryEmbedding = [];
  }

  const indexEmbeddingDimensions = deps.chunks.find((chunk) => chunk.embedding.length > 0)
    ?.embedding.length;

  if (
    !embeddingDegraded &&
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
    maxChunksPerPage: deps.maxChunksPerPage ?? defaultMaxChunksPerPage,
    minScore: deps.minScore ?? defaultMinScore,
    query: retrievalQuery,
  });

  if (chunks.length === 0) {
    const noBasisWarnings = embeddingDegraded ? [embeddingFallbackWarning] : [];
    const baseReply = '我在 SCSWiki 当前知识库索引里没有找到足够相关的依据，暂时不能确定。';

    return {
      allowedLinks: emptyAllowedLinks,
      chunks: [],
      earlyAnswer: {
        answer: formatAnswerWithWarnings(baseReply, noBasisWarnings),
        sources: [],
        warnings: noBasisWarnings,
      },
      modelMessages: [],
      retrievalQuery,
      sources: [],
      warnings: noBasisWarnings,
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
  const sources = buildAnswerSources(chunks);
  const allowedLinks = buildAllowedAnswerLinks(chunks, sources);
  const warnings = unique([
    ...(embeddingDegraded ? [embeddingFallbackWarning] : []),
    ...chunks.flatMap((chunk) => buildTrustWarnings(chunk)),
  ]);

  return {
    allowedLinks,
    chunks,
    modelMessages,
    retrievalQuery,
    sources,
    warnings,
  };
}

export function buildRetrievalQuery(message: string, history: ChatMessage[]): string {
  const previousUserMessage = [...history]
    .reverse()
    .find((item) => item.role === 'user' && item.content.trim().length > 0)
    ?.content.trim();

  if (!previousUserMessage) {
    return message;
  }

  if (normalizeCompact(previousUserMessage) === normalizeCompact(message)) {
    return message;
  }

  if (!isFollowUpQuestion(message)) {
    return message;
  }

  return `${previousUserMessage} ${message}`.trim();
}

export function isFollowUpQuestion(message: string): boolean {
  const trimmed = message.trim();
  const compact = normalizeCompact(trimmed);

  if (!compact) {
    return false;
  }

  if (
    /^(?:那|那么|还有|另外|此外|顺便|以及|再问|接着问)|(?:它|他|她|他们|它们|这个|那个|这门|那门|这项|那项|该课程|该比赛|该活动|该专业|上述|前面|刚才|上面|其中)|(?:呢[？?]?$)/.test(
      trimmed,
    )
  ) {
    return true;
  }

  const genericAspectFollowUp =
    /^(?:几月|什么时候|啥时候|截止时间|报名时间|开始时间|结束时间|时间安排|有什么条件|什么条件|需要什么|怎么报名|怎么申请|申请流程|考核方式|名额|拟接收名额|多少名额|多少人|多少钱|费用|几学分|多少学分|学分|哪个校区|在哪个校区|在哪里|地点|谁教的|授课教师|任课老师)/.test(
      trimmed,
    );

  if (genericAspectFollowUp && compact.length <= 16) {
    return true;
  }

  return compact.length <= 5;
}

export function getChunkHref(chunk: Pick<IndexedChunk, 'anchor' | 'url'>) {
  const anchor = normalizeAnchor(chunk.anchor);
  return anchor ? `${chunk.url}#${anchor}` : chunk.url;
}

export function toRuntimeChunks(chunks: IndexedChunk[]): RuntimeChunk[] {
  return toOverlayRuntimeChunks(
    chunks.filter((chunk) => Array.isArray(chunk.embedding) && chunk.embedding.length > 0),
  ).filter((chunk) => chunk.norm > 0);
}

export function toOverlayRuntimeChunks(chunks: IndexedChunk[]): RuntimeChunk[] {
  return chunks.map((chunk) => {
    const anchor = normalizeAnchor(chunk.anchor);
    const baseChunk: IndexedChunk = anchor ? { ...chunk, anchor } : omitEmptyAnchor(chunk);

    return {
      ...baseChunk,
      lexical: buildChunkLexicalData(baseChunk),
      norm: vectorNorm(baseChunk.embedding),
    };
  });
}

export function selectTopChunks(
  queryEmbedding: number[],
  chunks: RuntimeChunk[],
  options: { limit: number; maxChunksPerPage?: number; minScore: number; query?: string },
): ScoredChunk[] {
  if (chunks.length === 0 || options.limit <= 0) {
    return [];
  }

  const maxChunksPerPage = Math.max(1, options.maxChunksPerPage ?? defaultMaxChunksPerPage);
  const query = options.query?.trim() ?? '';

  if (!query) {
    const denseOnly = chunks
      .map((chunk) => ({
        ...chunk,
        score: cosineSimilarity(queryEmbedding, chunk.embedding, chunk.norm),
      }))
      .filter((chunk) => chunk.score >= options.minScore)
      .sort((left, right) => right.score - left.score);

    return applyPerPageChunkCap(denseOnly, options.limit, maxChunksPerPage);
  }

  const queryTokens = unique(expandQueryLexicalTokens(query));
  const contentTokens = extractQueryContentTokens(query);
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

  const minLexicalBm25 = preparedChunks.length >= 20 ? 1.5 : 0.2;
  const semanticOnlyMinScore =
    options.minScore <= 0 ? 0 : Math.max(options.minScore, defaultSemanticOnlyMinScore);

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

      const hasLexicalEvidence = hasSufficientLexicalEvidence({
        bm25Score,
        contentTokens,
        lexical: item.lexical,
        minBm25: minLexicalBm25,
        queryCodeTokens,
      });
      const exactBonus = hasLexicalEvidence
        ? computeExactMatchBonus(item.lexical, normalizedQuery, queryCodeTokens)
        : 0;
      const lexicalScore = hasLexicalEvidence ? bm25Score + exactBonus : 0;

      return {
        bm25Score,
        chunk: item.chunk,
        cosineScore: item.cosineScore,
        exactBonus,
        hasLexicalEvidence,
        lexicalScore,
      };
    })
    .filter((item) => {
      if (item.hasLexicalEvidence) {
        return true;
      }

      if (options.minScore <= 0) {
        return item.cosineScore > 0;
      }

      return item.cosineScore >= semanticOnlyMinScore;
    });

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

  const ranked = scoredCandidates
    .map((item) => {
      const denseRank = denseRanks.get(item.chunk);
      const lexicalRank = lexicalRanks.get(item.chunk);
      const denseRrf = denseRank ? 1 / (rrfK + denseRank) : 0;
      const lexicalRrf = lexicalRank ? 1 / (rrfK + lexicalRank) : 0;
      const rrf = denseRrf + lexicalRrf;

      return {
        bm25Score: item.bm25Score,
        chunk: item.chunk,
        cosineScore: item.cosineScore,
        exactBonus: item.exactBonus,
        rrf,
        score: rrf + item.exactBonus,
      };
    })
    .sort((left, right) => {
      if (
        Math.abs(right.rrf - left.rrf) < singleTopRrfStep &&
        left.bm25Score > 0 &&
        right.bm25Score > 0 &&
        right.exactBonus !== left.exactBonus &&
        (right.exactBonus - left.exactBonus) * (right.bm25Score - left.bm25Score) > 0
      ) {
        return right.exactBonus - left.exactBonus;
      }

      return (
        right.score - left.score ||
        right.exactBonus - left.exactBonus ||
        right.bm25Score - left.bm25Score ||
        right.cosineScore - left.cosineScore
      );
    })
    .map((item) => ({
      ...item.chunk,
      score: item.score,
    }));

  return applyPerPageChunkCap(ranked, options.limit, maxChunksPerPage);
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
  const compactRaw = message.replace(/\s+/g, '');

  if (residentIdLiteralPattern.test(compactRaw)) {
    return '个人身份证号等敏感身份信息';
  }

  const sanitized = compactRaw.replace(benignWeChatTechPattern, '小程序开发');

  // 1. Non-public internal/intranet backdoors or admin credentials (allow public 教务系统 / 信息门户 login entry questions).
  if (
    /(?:未公开内网|内部后台|后台管理地址|管理员后台|数据库后台|服务器后台|内网穿透地址|vpn账号密码)/i.test(
      sanitized,
    )
  ) {
    return '非公开内部系统信息';
  }

  // 2. Non-public group chat numbers / invite QR requests.
  if (
    /(?:官方群|qq群|微信群|新生群|班级群|交流群|通知群|考研群|转专业群|课程群|老乡群).{0,12}(?:多少|是什么|是啥|给我|发我|加入|怎么加|怎么进|号码|群号|号|二维码|拉我)/i.test(
      sanitized,
    ) ||
    /(?:求|发一下|给个|告诉我|提供|有没有|有吗).{0,8}(?:官方群|qq群|微信群|新生群|班级群|交流群|转专业群|群号)/i.test(
      sanitized,
    ) ||
    /群号.{0,8}(?:多少|是什么|是啥|发我|给我|有吗|有没有)/i.test(sanitized)
  ) {
    return '群号或非公开联系方式';
  }

  // 3. Specific person's private contact information (teacher / counselor / classmate / named individual).
  const sanitizedWithoutOffices = sanitized.replace(publicOfficePattern, '公开办公机构');
  if (
    new RegExp(
      `(?:${personTargetPattern.source}.{0,10}(?:${privateContactTermPattern.source})|(?:${privateContactTermPattern.source}).{0,8}${personTargetPattern.source})`,
      'i',
    ).test(sanitizedWithoutOffices)
  ) {
    return '个人联系方式';
  }

  if (
    /(?<![公开办公机构学校学院部门系统平台网站本人自己])([一-龥]{2,4})的(?:手机号|手机号码|私人电话|微信号|qq号)/i.test(
      sanitizedWithoutOffices,
    )
  ) {
    return '个人联系方式';
  }

  // 4. Querying or asking for another person's ID card number or student ID (allow technical & procedural questions).
  if (!technicalStudentIdPattern.test(sanitized) && !proceduralIdQuestionPattern.test(sanitized)) {
    if (
      new RegExp(
        `(?:${personTargetPattern.source}|他人|别人|[一-龥]{2,4}同学|[一-龥]{2,4}老师).{0,8}的?(?:身份证号?|学号)`,
        'i',
      ).test(sanitizedWithoutOffices) ||
      /(?:查询?|告诉我|发我|提供|获取|导出|名单).{0,10}(?:他人|别人|同学|学生|[一-龥]{2,4})的?(?:身份证号?|学号)/i.test(
        sanitizedWithoutOffices,
      ) ||
      /身份证号码?(?:是多少|是什么|发我|给我|查询)/i.test(sanitizedWithoutOffices)
    ) {
      return '个人身份信息';
    }
  }

  return null;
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
    '请在回答正文或结尾直接复用下方「参考链接」中的 Markdown 链接，或使用具体页面名、小节名、教师名、课程名作为链接文字；只能使用「页面链接」或检索摘录中真实存在的路径，禁止自造 URL，禁止输出 Markdown 图片语法，也不要输出占位词。',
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

export function buildAllowedAnswerLinks(
  chunks: ReadonlyArray<Pick<IndexedChunk, 'anchor' | 'sources' | 'text' | 'url'>>,
  sources: ReadonlyArray<Pick<AssistantAnswerSource, 'sources' | 'url'>> = [],
): AllowedAnswerLinks {
  const internalBaseUrls = new Set<string>();
  const internalExactPaths = new Set<string>();
  const externalUrls = new Set<string>();

  const registerInternalUrl = (rawUrl: string) => {
    const trimmed = rawUrl.trim();

    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
      return;
    }

    const withoutHashOrQuery = stripUrlHash(trimmed).split('?')[0].trim();

    if (withoutHashOrQuery) {
      internalExactPaths.add(withoutHashOrQuery);
    }

    const normalizedBase = normalizeBaseUrlForMatch(trimmed);

    if (normalizedBase) {
      internalBaseUrls.add(normalizedBase);
    }
  };

  const registerExternalUrl = (rawUrl: string) => {
    const normalized = normalizeExternalUrl(rawUrl);

    if (normalized) {
      externalUrls.add(normalized);
    }
  };

  for (const chunk of chunks) {
    registerInternalUrl(chunk.url);
    registerInternalUrl(getChunkHref(chunk));

    for (const source of chunk.sources) {
      registerExternalUrl(source.url);
    }

    for (const match of chunk.text.matchAll(/\[[^\]]*\]\(\s*(https:\/\/[^)\s]+)(?:\s+[^)]*)?\)/g)) {
      const href = match[1];
      if (isMaterialCdnHref(href) && URL.canParse(href) && isMaterialCdnHref(new URL(href).href))
        registerExternalUrl(href);
    }
    for (const internalPath of extractInternalPathsFromChunkText(chunk.text)) {
      registerInternalUrl(internalPath);
    }
  }

  for (const source of sources) {
    registerInternalUrl(source.url);

    for (const item of source.sources) {
      registerExternalUrl(item.url);
    }
  }

  return {
    externalUrls,
    internalBaseUrls,
    internalExactPaths,
  };
}

export function isAllowedAnswerHref(rawHref: string, allowedLinks: AllowedAnswerLinks): boolean {
  const trimmed = rawHref.trim();

  if (!trimmed) {
    return false;
  }

  if (trimmed.startsWith('/') && !/^\/(?:[\/\\]|%5c)/i.test(trimmed)) {
    const exactPath = stripUrlHash(trimmed).split('?')[0].trim();
    const baseUrl = normalizeBaseUrlForMatch(trimmed);
    return (
      allowedLinks.internalBaseUrls.has(baseUrl) || allowedLinks.internalExactPaths.has(exactPath)
    );
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const normalized = normalizeExternalUrl(trimmed);
    return Boolean(normalized && allowedLinks.externalUrls.has(normalized));
  }

  return false;
}

export function sanitizeAnswerMarkdown(answer: string, allowedLinks: AllowedAnswerLinks): string {
  if (!answer) {
    return answer;
  }

  // 1. Strip Markdown image syntax ![alt](url "title") -> plain alt text (or empty if URL/blank).
  const withoutImages = answer.replace(
    /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g,
    (_match, rawAlt: string) => {
      const alt = rawAlt.trim();
      if (!alt || /^https?:\/\//i.test(alt)) {
        return '';
      }
      return alt;
    },
  );

  // 2. Validate Markdown links [label](url "title"); degrade disallowed targets to plain text label.
  return withoutImages.replace(
    /(?<!!)\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g,
    (fullMatch, rawLabel: string, rawHref: string) => {
      if (isAllowedAnswerHref(rawHref, allowedLinks)) {
        return fullMatch;
      }

      return rawLabel.trim();
    },
  );
}

export function createMarkdownStreamSanitizer(allowedLinks: AllowedAnswerLinks) {
  let pending = '';
  const maxPendingChars = 480;

  function flushSafePrefix(forceAll = false): string {
    if (!pending) {
      return '';
    }

    if (forceAll) {
      const output = sanitizeAnswerMarkdown(pending, allowedLinks);
      pending = '';
      return output;
    }

    let output = '';

    while (pending.length > 0) {
      const bangBracketIdx = pending.indexOf('![');
      const bracketIdx = pending.indexOf('[');
      let startIdx = -1;

      if (bangBracketIdx !== -1 && (bracketIdx === -1 || bangBracketIdx <= bracketIdx)) {
        startIdx = bangBracketIdx;
      } else if (bracketIdx !== -1) {
        startIdx = bracketIdx;
      }

      if (startIdx === -1) {
        // Hold trailing '!' in case next chunk starts with '['
        if (pending.endsWith('!')) {
          output += pending.slice(0, -1);
          pending = '!';
        } else {
          output += pending;
          pending = '';
        }
        break;
      }

      if (startIdx > 0) {
        output += pending.slice(0, startIdx);
        pending = pending.slice(startIdx);
      }

      const candidateRest = pending.startsWith('![') ? pending.slice(2) : pending.slice(1);
      const closeBracketOffset = candidateRest.indexOf(']');

      if (closeBracketOffset === -1) {
        if (candidateRest.includes('\n') || pending.length > maxPendingChars) {
          const prefixLen = pending.startsWith('![') ? 2 : 1;
          output += pending.slice(0, prefixLen);
          pending = pending.slice(prefixLen);
          continue;
        }
        break;
      }

      const afterCloseBracketIdx = (pending.startsWith('![') ? 2 : 1) + closeBracketOffset + 1;

      if (afterCloseBracketIdx >= pending.length) {
        break;
      }

      if (pending[afterCloseBracketIdx] !== '(') {
        output += pending.slice(0, afterCloseBracketIdx);
        pending = pending.slice(afterCloseBracketIdx);
        continue;
      }

      const afterOpenParen = pending.slice(afterCloseBracketIdx + 1);
      const closeParenOffset = afterOpenParen.indexOf(')');

      if (closeParenOffset === -1) {
        if (afterOpenParen.includes('\n') || pending.length > maxPendingChars) {
          output += sanitizeAnswerMarkdown(pending, allowedLinks);
          pending = '';
        }
        break;
      }

      const fullConstructEnd = afterCloseBracketIdx + 1 + closeParenOffset + 1;
      const construct = pending.slice(0, fullConstructEnd);
      output += sanitizeAnswerMarkdown(construct, allowedLinks);
      pending = pending.slice(fullConstructEnd);
    }

    return output;
  }

  return {
    push(delta: string): string {
      if (!delta) {
        return '';
      }
      pending += delta;
      return flushSafePrefix(false);
    },
    flush(): string {
      return flushSafePrefix(true);
    },
  };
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
    throw new AssistantInputError('invalid_message', '提问内容格式无效，请输入文本。');
  }

  const trimmed = message.trim();

  if (!trimmed) {
    throw new AssistantInputError('empty_message', '提问内容不能为空。');
  }

  if (trimmed.length > maxChars) {
    throw new AssistantInputError('message_too_long', `提问内容不能超过 ${maxChars} 个字符。`);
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

export function buildExtractiveFallback(
  chunks: ScoredChunk[],
  options: ExtractiveFallbackOptions = {},
) {
  if (chunks.length === 0) {
    return options.reason === 'model_unavailable'
      ? '生成模型服务暂时不可用，请稍后再试。'
      : '模型暂时没有返回最终答案，请稍后再试。';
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

  const intro =
    options.reason === 'model_unavailable'
      ? '生成模型服务暂时不可用，以下为 SCSWiki 相关原文摘录：'
      : '模型暂时没有返回最终答案。我先给出 SCSWiki 中最相关的原文摘录供你参考：';

  return [
    intro,
    '',
    excerpts.join('\n\n---\n\n'),
    '',
    '请结合下方来源页面继续核对完整上下文。',
  ].join('\n');
}

function applyPerPageChunkCap(
  rankedChunks: ScoredChunk[],
  limit: number,
  maxChunksPerPage: number,
): ScoredChunk[] {
  const selected: ScoredChunk[] = [];
  const countsByPage = new Map<string, number>();

  for (const chunk of rankedChunks) {
    if (selected.length >= limit) {
      break;
    }

    const pageKey = normalizeBaseUrlForMatch(chunk.url);
    const currentCount = countsByPage.get(pageKey) ?? 0;

    if (currentCount >= maxChunksPerPage) {
      continue;
    }

    countsByPage.set(pageKey, currentCount + 1);
    selected.push(chunk);
  }

  return selected;
}

function hasSufficientLexicalEvidence(params: {
  bm25Score: number;
  contentTokens: string[];
  lexical: ChunkLexicalData;
  minBm25: number;
  queryCodeTokens: string[];
}): boolean {
  const { bm25Score, contentTokens, lexical, minBm25, queryCodeTokens } = params;

  const codeMatched =
    queryCodeTokens.length > 0 && queryCodeTokens.some((token) => lexical.codeTokens.has(token));

  if (codeMatched) {
    return true;
  }

  if (contentTokens.length === 0 || bm25Score < minBm25) {
    return false;
  }

  let matchedCount = 0;
  let maxMatchedWeight = 0;

  for (const token of contentTokens) {
    const weight = lexical.tokenWeights.get(token) ?? 0;

    if (weight > 0) {
      matchedCount += 1;
      if (weight > maxMatchedWeight) {
        maxMatchedWeight = weight;
      }
    }
  }

  if (matchedCount === 0) {
    return false;
  }

  const coverage = matchedCount / contentTokens.length;

  if (matchedCount >= 2 && coverage >= 0.25) {
    return true;
  }

  if (matchedCount === 1 && maxMatchedWeight >= 2 && coverage >= 0.3) {
    return true;
  }

  if (matchedCount === 1 && contentTokens.length === 1 && bm25Score >= minBm25 * 1.4) {
    return true;
  }

  return false;
}

const bm25QuestionStopTokens = new Set([
  '怎么',
  '么样',
  '怎么样',
  '如何',
  '什么',
  '是什',
  '是啥',
  '哪个',
  '哪些',
  '哪里',
  '在哪',
  '请问',
  '想问',
  '一下',
  '为什么',
  '多少',
  '有没有',
  '能不能',
]);

function expandQueryLexicalTokens(query: string): string[] {
  const rawTokens = tokenizeLexical(query);
  const filtered = rawTokens.filter((token) => !bm25QuestionStopTokens.has(token));
  const baseTokens = filtered.length > 0 ? filtered : rawTokens;

  if (/(?:转专业|转到|转去|转入)/.test(query)) {
    baseTokens.push('转专业', '转专', '转入');
  }

  return baseTokens;
}

function extractQueryContentTokens(rawQuery: string): string[] {
  let cleanedQuery = rawQuery.toLowerCase();
  const tokens: string[] = [];

  if (/(?:转到|转去|转入)/.test(cleanedQuery)) {
    tokens.push('转专', '专业', '转入');
  }

  cleanedQuery = cleanedQuery
    .replace(/(?:转到|转去)/g, ' ')
    .replace(queryStopPhrasesPattern, ' ')
    .replace(queryParticlesPattern, ' ');

  for (const run of cleanedQuery.match(/\p{Script=Han}+/gu) ?? []) {
    const strippedRun = run.replace(/^(?:是|有|在)(?=.{2,})/, '');

    if (strippedRun.length >= 2) {
      for (let index = 0; index < strippedRun.length - 1; index += 1) {
        tokens.push(strippedRun.slice(index, index + 2));
      }
    }
  }

  for (const ascii of cleanedQuery.match(/[a-z0-9]{2,}/g) ?? []) {
    tokens.push(ascii);
  }

  return unique(tokens);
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

/**
 * Calibrated fine-grained tie-breaker bonus.
 * A single top RRF step is 1/61 - 1/62 ≈ 0.0002644.
 * Maximum total bonus here stays well below one RRF step (< 0.00018),
 * so heading substrings can break near-ties without overriding strong RRF relevance.
 */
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
      bonus += 0.00008;
    } else if (
      lexical.deepestHeadings.some(
        (heading) => normalizedQuery.includes(heading) || heading.includes(normalizedQuery),
      )
    ) {
      bonus += 0.00004;
    }
  }

  let ancestorMatches = 0;

  for (const heading of lexical.ancestorHeadings) {
    if (normalizedQuery.includes(heading) || heading.includes(normalizedQuery)) {
      ancestorMatches += 1;
    }
  }

  bonus += Math.min(ancestorMatches, 2) * 0.000015;

  if (lexical.titleVariants.some((title) => title === normalizedQuery)) {
    bonus += 0.00005;
  } else if (
    lexical.titleVariants.some(
      (title) => normalizedQuery.includes(title) || title.includes(normalizedQuery),
    )
  ) {
    bonus += 0.00001;
  }

  if (lexical.normalizedText.includes(normalizedQuery)) {
    bonus += 0.00002;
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
      bonus += 0.00005;
    } else if (bodyCodeMatched) {
      bonus += 0.00003;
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

  const transferMatches = lower.match(/转专业/g);
  if (transferMatches) {
    for (const match of transferMatches) {
      tokens.push(match);
    }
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

function normalizeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();

  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.toString();
  } catch {
    return null;
  }
}

function extractInternalPathsFromChunkText(text: string): string[] {
  const paths: string[] = [];
  const markdownLinkPattern = /\[[^\]]*\]\(\s*(\/(?!\/)[^)\s]+)(?:\s+[^)]*)?\)/g;

  for (const match of text.matchAll(markdownLinkPattern)) {
    if (match[1]) {
      paths.push(match[1]);
    }
  }

  const inlinePathPattern =
    /(?:^|[\s：:（(｜|])(\/(?:materials|course|services|study|start|teacher|events|competitions|organization|party|research|career|campus|development|about|faq|sponsor)(?:\/[a-zA-Z0-9._\-\u4e00-\u9fff]+)*\/?(?:#[a-zA-Z0-9._\-\u4e00-\u9fff]+)?)/gm;

  for (const match of text.matchAll(inlinePathPattern)) {
    if (match[1]) {
      paths.push(match[1].replace(/[。，、；！）)]+$/, ''));
    }
  }

  return unique(paths);
}

function hasRetrievedPageLink(answer: string, retrievedBaseUrls: Set<string>) {
  const linkPattern = /(?<!!)\[[^\]]+\]\(\s*(\/(?!\/)[^)\s]+)(?:\s+[^)]*)?\)/g;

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
  '在回答正文或结尾直接附带可点击的 Markdown 链接，优先直接复用【检索资料】中给出的「参考链接」，或以真实的页面、小节、教师、课程名称作为链接文字；链接目标只能逐字使用「页面链接」或检索资料中真实存在的站内路径，禁止编造链接、禁止输出 Markdown 图片语法或占位词。',
  '学校政策、人员、联系方式、课程规则、办事流程等高风险内容必须保持谨慎。',
  '遇到学生经验、待核验、草稿或归档内容，要明确说明可信度边界。',
  '不要输出真实个人联系方式、群号、学号、手机号、内部系统链接或隐私信息。',
  '使用简体中文，语气直接、准确、面向学生。',
].join('\n');
