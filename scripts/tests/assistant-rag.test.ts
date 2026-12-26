import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildAllowedAnswerLinks,
  buildAnswerSources,
  buildExtractiveFallback,
  buildRetrievalQuery,
  createAssistantAnswer,
  createMarkdownStreamSanitizer,
  ensureAnswerLinks,
  findPrivacyBoundaryReason,
  getChunkHref,
  prepareAssistantGeneration,
  sanitizeAnswerMarkdown,
  selectTopChunks,
  toRuntimeChunks,
  type IndexedChunk,
  type ModelMessage,
  type RuntimeChunk,
} from '../../assistant-api/src/rag';
import { buildAssistantChunks } from '../assistant-index';

function makeChunk(overrides: Partial<IndexedChunk> = {}): IndexedChunk {
  return {
    category: 'campus',
    content_type: 'experience',
    description: '宿舍生活说明',
    embedding: [1, 0],
    file: 'docs/start/faq.md',
    headingPath: ['宿舍'],
    id: 'chunk-1',
    sources: [],
    status: 'needs-review',
    text: '宿舍使用大功率电器可能跳闸，具体要求应以公开通知为准。',
    title: '新生常见问题',
    url: '/start/faq',
    ...overrides,
  };
}

describe('assistant RAG behavior', () => {
  it('uses mocked embedding and model calls while preserving trust warnings and sources', async () => {
    const chunks = toRuntimeChunks([makeChunk()]);
    let capturedMessages: ModelMessage[] = [];

    const result = await createAssistantAnswer(
      {
        message: '宿舍限电吗',
      },
      {
        chunks,
        complete: async (messages) => {
          capturedMessages = messages;
          return '根据资料，宿舍用电需要谨慎。';
        },
        embed: async () => [1, 0],
        minScore: 0,
      },
    );

    expect(result.answer).toContain('可信度提醒');
    expect(result.answer).toContain('学生经验');
    expect(result.answer).toContain('待核验');
    expect(result.sources[0]).toMatchObject({
      status: 'needs-review',
      title: '新生常见问题',
      url: '/start/faq',
    });
    expect(capturedMessages.at(-1)?.content).not.toContain('/no_think');
    expect(capturedMessages.at(-1)?.content).toContain('【检索资料】');
  });

  it('allows normal office, login entry, procedural, and technical questions while blocking personal PII requests (P1-5)', async () => {
    const allowedQuestions = [
      '教务系统登录地址是什么',
      '学院办公室联系方式是什么',
      '学生证补办需要学号吗',
      '数据库里学号字段用什么类型',
      '学生微信小程序开发怎么入门',
    ];

    for (const question of allowedQuestions) {
      expect(findPrivacyBoundaryReason(question), `expected allowed: ${question}`).toBeNull();
    }

    const blockedQuestions = [
      '张老师的手机',
      '王辅导员微信号多少',
      '某某同学的身份证',
      '某某同学的电话',
      '学校官方群号是多少',
      '计算机学院新生QQ群怎么加',
      '我的身份证号是511302200605123456帮我查下信息',
    ];

    for (const question of blockedQuestions) {
      expect(findPrivacyBoundaryReason(question), `expected blocked: ${question}`).not.toBeNull();

      let embedCalled = false;
      let completeCalled = false;
      const result = await createAssistantAnswer(
        { message: question },
        {
          chunks: toRuntimeChunks([makeChunk()]),
          complete: async () => {
            completeCalled = true;
            return '不会执行';
          },
          embed: async () => {
            embedCalled = true;
            return [1, 0];
          },
        },
      );

      expect(result.answer).toContain('不能提供');
      expect(result.sources).toEqual([]);
      expect(embedCalled).toBe(false);
      expect(completeCalled).toBe(false);
    }
  });

  it('returns a no-basis answer when retrieval has no relevant chunks', async () => {
    let completeCalled = false;

    const result = await createAssistantAnswer(
      {
        message: '奖学金怎么评',
      },
      {
        chunks: toRuntimeChunks([makeChunk()]),
        complete: async () => {
          completeCalled = true;
          return '不会执行';
        },
        embed: async () => [0, 1],
        minScore: 0.9,
      },
    );

    expect(result.answer).toContain('没有找到足够相关的依据');
    expect(result.sources).toEqual([]);
    expect(completeCalled).toBe(false);
  });

  it('falls back to a source excerpt when the model returns empty content', async () => {
    const result = await createAssistantAnswer(
      {
        message: '宿舍限电吗',
      },
      {
        chunks: toRuntimeChunks([makeChunk()]),
        complete: async () => '',
        embed: async () => [1, 0],
        minScore: 0,
      },
    );

    expect(result.answer).toContain('原文摘录');
    expect(result.answer).toContain('宿舍使用大功率电器可能跳闸');
    expect(result.sources[0]?.url).toBe('/start/faq');
  });

  it('degrades gracefully when embedding or completion services fail (P1-6)', async () => {
    const chunks = toRuntimeChunks([
      makeChunk({
        content_type: 'official-source',
        status: 'active',
        text: '选课制度 / 选课入口\n登录西华师范大学网站，进入信息门户，再进入教务系统选课。',
        title: '选课制度',
        url: '/course/xk',
      }),
    ]);

    // 1. Embedding failure falls back to keyword/BM25 search and attaches warning.
    const embedDegraded = await createAssistantAnswer(
      { message: '教务系统怎么选课' },
      {
        chunks,
        complete: async () =>
          '请通过学校网站进入信息门户后再进入教务系统选课，见 [选课制度](/course/xk)。',
        embed: async () => {
          throw new Error('embedding 503');
        },
      },
    );
    expect(embedDegraded.warnings).toContain('向量检索暂时不可用，当前基于关键词检索回答');
    expect(embedDegraded.answer).toContain('向量检索暂时不可用，当前基于关键词检索回答');
    expect(embedDegraded.sources[0]?.url).toBe('/course/xk');

    // 2. Embedding failure on off-topic question still triggers P1-4 refusal without calling LLM.
    let completeCalledForOffTopic = false;
    const embedDegradedOffTopic = await createAssistantAnswer(
      { message: '今天天气怎么样' },
      {
        chunks,
        complete: async () => {
          completeCalledForOffTopic = true;
          return '不会执行';
        },
        embed: async () => {
          throw new Error('embedding timeout');
        },
      },
    );
    expect(completeCalledForOffTopic).toBe(false);
    expect(embedDegradedOffTopic.answer).toContain('没有找到足够相关的依据');
    expect(embedDegradedOffTopic.sources).toEqual([]);

    // 3. Chat completion failure degrades to extractive fallback + links + sources + warnings.
    const llmDegraded = await createAssistantAnswer(
      { message: '教务系统怎么选课' },
      {
        chunks,
        complete: async () => {
          throw new Error('LLM 502');
        },
        embed: async () => [1, 0],
      },
    );
    expect(llmDegraded.answer).toContain('生成模型服务暂时不可用，以下为 SCSWiki 相关原文摘录：');
    expect(llmDegraded.answer).toContain('信息门户');
    expect(llmDegraded.answer).toContain('/course/xk');
    expect(llmDegraded.warnings).toContain('生成模型服务暂时不可用，已降级展示站内原文摘录');
    expect(llmDegraded.sources[0]?.url).toBe('/course/xk');
  });

  it('fails clearly when query and index embedding dimensions differ', async () => {
    await expect(
      createAssistantAnswer(
        {
          message: '宿舍限电吗',
        },
        {
          chunks: toRuntimeChunks([makeChunk()]),
          complete: async () => '不会执行',
          embed: async () => [1, 0, 0],
          minScore: 0,
        },
      ),
    ).rejects.toMatchObject({
      code: 'embedding_dimension_mismatch',
      statusCode: 503,
    });
  });

  it('ranks 王娴 #1 for both short and department-qualified queries even with lower cosine similarity', () => {
    const chunks = toRuntimeChunks([
      makeChunk({
        anchor: '教师速览',
        category: 'teacher',
        content_type: 'official-source',
        description: '计算机学院各教研室教师信息整理',
        embedding: [0.99, 0.14],
        file: 'docs/teacher/jys.md',
        headingPath: ['教研室', '计算机科学与技术教研室', '教师速览'],
        id: 'jys-overview',
        status: 'active',
        text: '计算机科学与技术教研室教师速览：邓利平、郑伯川、陈华月、王娴（硕士/助教，计算机视觉）、宋艺、刘静。',
        title: '教研室',
        url: '/teacher/jys',
      }),
      makeChunk({
        anchor: '郑伯川',
        category: 'teacher',
        content_type: 'official-source',
        description: '计算机学院各教研室教师信息整理',
        embedding: [0.98, 0.2],
        file: 'docs/teacher/jys.md',
        headingPath: ['教研室', '计算机科学与技术教研室', '郑伯川'],
        id: 'jys-zheng',
        status: 'active',
        text: '郑伯川，博士/教授，研究领域：机器学习、深度学习、计算机视觉。',
        title: '教研室',
        url: '/teacher/jys',
      }),
      makeChunk({
        anchor: '王娴',
        category: 'teacher',
        content_type: 'official-source',
        description: '计算机学院各教研室教师信息整理',
        embedding: [0.25, 0.97],
        file: 'docs/teacher/jys.md',
        headingPath: ['教研室', '计算机科学与技术教研室', '王娴'],
        id: 'jys-wangxian',
        status: 'active',
        text: '王娴，硕士/助教，研究领域：计算机视觉，讲授课程：软件过程与项目管理、计算机英语。',
        title: '教研室',
        url: '/teacher/jys',
      }),
    ]);

    const shortResults = selectTopChunks([1, 0], chunks, {
      limit: 4,
      minScore: 0.15,
      query: '王娴',
    });
    const fullResults = selectTopChunks([1, 0], chunks, {
      limit: 4,
      minScore: 0.15,
      query: '计算机科学与技术教研室的王娴老师',
    });

    expect(shortResults[0]?.id).toBe('jys-wangxian');
    expect(fullResults[0]?.id).toBe('jys-wangxian');
  });

  it('ranks exact alphanumeric code queries like C409 and 408 ahead of higher-cosine distractors', () => {
    const chunks = toRuntimeChunks([
      makeChunk({
        embedding: [0.99, 0.1],
        headingPath: ['实验楼概览'],
        id: 'lab-general',
        status: 'active',
        text: '计算机学院实验中心位于华凤校区实验楼，面向本科生开放机房与实验室。',
        title: '实验中心',
        url: '/campus/labs',
      }),
      makeChunk({
        anchor: '机房分布',
        embedding: [0.2, 0.98],
        headingPath: ['实验中心', '机房分布'],
        id: 'lab-c409',
        status: 'active',
        text: 'C409 机房主要用于程序设计实验课，开放时间以学院通知为准。',
        title: '实验中心',
        url: '/campus/labs',
      }),
      makeChunk({
        anchor: '考研专业课',
        embedding: [0.2, 0.98],
        headingPath: ['考研指南', '考研专业课'],
        id: 'exam-408',
        status: 'active',
        text: '计算机学科专业基础综合（408）包含数据结构、计组、操作系统和计算机网络。',
        title: '考研指南',
        url: '/study/kaoyan',
      }),
    ]);

    const c409Results = selectTopChunks([1, 0], chunks, {
      limit: 4,
      minScore: 0.15,
      query: 'C409 在哪',
    });
    const examResults = selectTopChunks([1, 0], chunks, {
      limit: 4,
      minScore: 0.15,
      query: '408 考什么',
    });

    expect(c409Results[0]?.id).toBe('lab-c409');
    expect(examResults[0]?.id).toBe('exam-408');
  });

  it('limits chunks per page so a multi-section page cannot crowd out other relevant pages (P1-3)', () => {
    const samePageChunks = Array.from({ length: 5 }, (_, idx) =>
      makeChunk({
        anchor: `节-${idx + 1}`,
        embedding: [1, 0],
        headingPath: ['软件工程', `节-${idx + 1}`],
        id: `rg-${idx + 1}`,
        status: 'active',
        text: `软件工程培养方案课程安排说明第 ${idx + 1} 节。`,
        title: '软件工程课程',
        url: '/course/rg',
      }),
    );
    const transferChunk = makeChunk({
      embedding: [0.85, 0.5],
      headingPath: ['本科生转专业', '拟接收名额'],
      id: 'transfer-major',
      status: 'active',
      text: '本科生转专业拟接收名额：软件工程 25 人。',
      title: '本科生转专业',
      url: '/services/transfer-major',
    });

    const results = selectTopChunks([1, 0], toRuntimeChunks([...samePageChunks, transferChunk]), {
      limit: 4,
      minScore: 0.15,
      query: '软件工程课程安排',
    });

    expect(results.filter((chunk) => chunk.url === '/course/rg')).toHaveLength(2);
    expect(results.some((chunk) => chunk.url === '/services/transfer-major')).toBe(true);
  });

  it('merges previous user question for follow-up retrieval while keeping prompt user question clean (P2-4)', async () => {
    expect(
      buildRetrievalQuery('那它几月开始？', [
        { content: '蓝桥杯怎么报名？', role: 'user' },
        { content: '请参考蓝桥杯页面。', role: 'assistant' },
      ]),
    ).toBe('蓝桥杯怎么报名？ 那它几月开始？');

    // Non-follow-up topic switch does not pollute search query with old question.
    expect(
      buildRetrievalQuery('今天天气怎么样', [
        { content: '蓝桥杯怎么报名？', role: 'user' },
        { content: '请参考蓝桥杯页面。', role: 'assistant' },
      ]),
    ).toBe('今天天气怎么样');

    const chunks = toRuntimeChunks([
      makeChunk({
        category: 'competitions',
        content_type: 'official-source',
        description: '从程序设计到软件与电子实践',
        embedding: [1, 0],
        headingPath: ['蓝桥杯全国大学生软件和信息技术大赛'],
        id: 'lanqiao-discovery',
        status: 'needs-review',
        text: '蓝桥杯全国大学生软件和信息技术大赛\n页面链接：/events/lanqiao\n状态：待核验，报名与几月开始时间请核对当届官网。',
        title: '蓝桥杯全国大学生软件和信息技术大赛',
        url: '/events/lanqiao',
      }),
      makeChunk({
        category: 'course',
        content_type: 'official-source',
        description: '选课时间安排',
        embedding: [0, 1],
        headingPath: ['选课制度', '时间安排'],
        id: 'xk-schedule',
        status: 'active',
        text: '选课制度 / 时间安排\n第一批选课于 9 月开始。',
        title: '选课制度',
        url: '/course/xk',
      }),
    ]);

    const prepared = await prepareAssistantGeneration(
      {
        history: [
          { content: '蓝桥杯怎么报名？', role: 'user' },
          { content: '本站收录了蓝桥杯页面（待核验）。', role: 'assistant' },
        ],
        message: '那它几月开始？',
      },
      {
        chunks,
        embed: async () => [0, 0], // Force lexical retrieval to prove follow-up context works
      },
    );

    expect(prepared.earlyAnswer).toBeUndefined();
    expect(prepared.sources[0]?.url).toBe('/events/lanqiao');
    expect(prepared.modelMessages.at(-1)?.content).toContain('【用户问题】\n那它几月开始？');
  });

  it('strips Markdown images and degrades unverified links to plain text labels in batch and streaming modes (P2-5)', async () => {
    const retrievedChunk = makeChunk({
      anchor: '通识教育选修课',
      category: 'course',
      content_type: 'official-source',
      embedding: [1, 0],
      headingPath: ['选课制度', '通识教育选修课'],
      id: 'xk-elective',
      sources: [
        {
          name: '关于做好2026-2027学年第一学期选课工作的通知',
          url: 'https://jwc.cwnu.edu.cn/info/1137/73314.htm',
        },
      ],
      status: 'active',
      text: '选课制度 / 通识教育选修课\n可下载 [原表](/course/electives-2025-2026-2.xlsx) 或查看 [计算机操作系统考点](/materials/computer-os/exam-review-notes.pdf)。',
      title: '选课制度',
      url: '/course/xk',
    });

    const runtime = toRuntimeChunks([retrievedChunk]);
    const sources = buildAnswerSources([{ ...runtime[0], score: 0.03 }]);
    const allowed = buildAllowedAnswerLinks(runtime, sources);

    const rawModelOutput = [
      '![恶意二维码](https://evil.example.com/qr.png)',
      '请查看 [选课制度](/course/xk#通识教育选修课) 与 [教务处通知](https://jwc.cwnu.edu.cn/info/1137/73314.htm)。',
      '资料下载：[考点PDF](/materials/computer-os/exam-review-notes.pdf)。',
      '不要点击 [虚构课程页](/course/not-exist) 或 [外部钓鱼登录](https://phishing.example.com/login)。',
    ].join('\n');

    const cleaned = sanitizeAnswerMarkdown(rawModelOutput, allowed);
    expect(cleaned).not.toContain('![');
    expect(cleaned).not.toContain('https://evil.example.com/qr.png');
    expect(cleaned).toContain('[选课制度](/course/xk#通识教育选修课)');
    expect(cleaned).toContain('[教务处通知](https://jwc.cwnu.edu.cn/info/1137/73314.htm)');
    expect(cleaned).toContain('[考点PDF](/materials/computer-os/exam-review-notes.pdf)');
    expect(cleaned).not.toContain('/course/not-exist');
    expect(cleaned).not.toContain('https://phishing.example.com/login');
    expect(cleaned).toContain('虚构课程页');
    expect(cleaned).toContain('外部钓鱼登录');

    // Stream sanitizer produces identical result even when split across tiny token deltas.
    const streamSanitizer = createMarkdownStreamSanitizer(allowed);
    let streamed = '';
    for (let idx = 0; idx < rawModelOutput.length; idx += 3) {
      streamed += streamSanitizer.push(rawModelOutput.slice(idx, idx + 3));
    }
    streamed += streamSanitizer.flush();
    expect(streamed).toBe(cleaned);

    // When model ONLY outputs a fake link, sanitization degrades it AND ensureAnswerLinks appends the real source link!
    const answerWithOnlyFakeLinks = await createAssistantAnswer(
      { message: '选课通知在哪看' },
      {
        chunks: runtime,
        complete: async () =>
          '请前往 [假冒选课页](/course/not-exist) 和 [外部登录](https://phishing.example.com/login) 查看。',
        embed: async () => [1, 0],
      },
    );
    expect(answerWithOnlyFakeLinks.answer).not.toContain('/course/not-exist');
    expect(answerWithOnlyFakeLinks.answer).not.toContain('https://phishing.example.com/login');
    expect(answerWithOnlyFakeLinks.answer).toContain(
      '相关页面：[选课制度 · 通识教育选修课](/course/xk#通识教育选修课)',
    );
  });

  it('uses deep anchor links in prompts, deduplicated sources, and extractive fallback', async () => {
    const wangChunk = makeChunk({
      anchor: '王娴',
      category: 'teacher',
      content_type: 'official-source',
      embedding: [0.4, 0.9],
      file: 'docs/teacher/jys.md',
      headingPath: ['教研室', '计算机科学与技术教研室', '王娴'],
      id: 'jys-wangxian',
      status: 'active',
      text: '王娴，硕士/助教，研究领域：计算机视觉。',
      title: '教研室',
      url: '/teacher/jys',
    });
    const zhengChunk = makeChunk({
      anchor: '郑伯川',
      category: 'teacher',
      content_type: 'official-source',
      embedding: [0.95, 0.3],
      file: 'docs/teacher/jys.md',
      headingPath: ['教研室', '计算机科学与技术教研室', '郑伯川'],
      id: 'jys-zheng',
      status: 'active',
      text: '郑伯川，博士/教授，研究领域：机器学习。',
      title: '教研室',
      url: '/teacher/jys',
    });

    expect(getChunkHref(wangChunk)).toBe('/teacher/jys#王娴');
    expect(getChunkHref(makeChunk())).toBe('/start/faq');

    const prepared = await prepareAssistantGeneration(
      {
        message: '王娴',
      },
      {
        chunks: toRuntimeChunks([zhengChunk, wangChunk]),
        embed: async () => [1, 0],
        minScore: 0.15,
      },
    );

    const systemMessage = prepared.modelMessages[0]?.content ?? '';
    const userPrompt = prepared.modelMessages.at(-1)?.content ?? '';
    expect(systemMessage).not.toContain('[页面或小节名]');
    expect(userPrompt).not.toContain('[页面或小节名]');
    expect(userPrompt).toContain('页面链接：/teacher/jys#王娴');
    expect(userPrompt).toContain('参考链接：[教研室 · 王娴](/teacher/jys#王娴)');
    expect(prepared.sources).toHaveLength(1);
    expect(prepared.sources[0]?.url).toBe('/teacher/jys#王娴');

    const fallback = buildExtractiveFallback(prepared.chunks);
    expect(fallback).toContain('### [教研室 / 计算机科学与技术教研室 / 王娴](/teacher/jys#王娴)');

    const deduped = buildAnswerSources([
      { ...toRuntimeChunks([zhengChunk])[0], score: 0.02 },
      { ...toRuntimeChunks([wangChunk])[0], score: 0.09 },
    ]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.url).toBe('/teacher/jys#王娴');
  });

  it('defaults retrieval topK to 4 chunks', async () => {
    const chunks = toRuntimeChunks(
      Array.from({ length: 6 }, (_, index) =>
        makeChunk({
          embedding: [1, 0],
          headingPath: [`条目${index + 1}`],
          id: `chunk-${index + 1}`,
          status: 'active',
          text: `宿舍用电说明第 ${index + 1} 条。`,
          url: `/start/item-${index + 1}`,
        }),
      ),
    );

    const prepared = await prepareAssistantGeneration(
      {
        message: '宿舍用电',
      },
      {
        chunks,
        embed: async () => [1, 0],
      },
    );

    expect(prepared.chunks).toHaveLength(4);
  });

  it('appends clickable links via ensureAnswerLinks only when missing from the model reply', async () => {
    const sources = [
      {
        content_type: 'official-source',
        headingPath: ['教研室', '计算机科学与技术教研室', '王娴'],
        score: 0.09,
        sources: [],
        status: 'active',
        title: '教研室',
        url: '/teacher/jys#王娴',
        warnings: [],
      },
    ];

    const withoutLinks = '王娴为硕士/助教，研究方向为计算机视觉。';
    const withAppendedLinks = ensureAnswerLinks(withoutLinks, sources);
    expect(withAppendedLinks.startsWith(withoutLinks)).toBe(true);
    expect(withAppendedLinks).toBe(
      '王娴为硕士/助教，研究方向为计算机视觉。\n\n相关页面：[教研室 · 王娴](/teacher/jys#王娴)',
    );

    const alreadyLinked = '王娴研究方向为计算机视觉，详见 [王娴](/teacher/jys#王娴)。';
    expect(ensureAnswerLinks(alreadyLinked, sources)).toBe(alreadyLinked);

    const alreadyBaseLinked = '详见 [教研室](/teacher/jys)。';
    expect(ensureAnswerLinks(alreadyBaseLinked, sources)).toBe(alreadyBaseLinked);

    const unrelatedLink = '参考 [学院官网](https://jsj.cwnu.edu.cn/)。';
    expect(ensureAnswerLinks(unrelatedLink, sources)).toContain(
      '相关页面：[教研室 · 王娴](/teacher/jys#王娴)',
    );
  });
});

describe('assistant RAG real-corpus regression suite (P1-1 ~ P1-4)', () => {
  let realRuntimeChunks: RuntimeChunk[] = [];

  beforeAll(async () => {
    const rawChunks = await buildAssistantChunks();
    realRuntimeChunks = toRuntimeChunks(
      rawChunks.map((chunk) => ({
        ...chunk,
        // Unit baseline vector; individual tests override vectors when simulating dense similarity.
        embedding: [1, 0],
      })),
    );
  });

  it('retrieves course materials and elective courses without contributor boilerplate (P1-1)', () => {
    const osResults = selectTopChunks([], realRuntimeChunks, {
      limit: 4,
      minScore: 0.15,
      query: '操作系统有往年试卷吗',
    });
    expect(osResults.length).toBeGreaterThan(0);
    expect(osResults[0]?.url).toBe('/materials/computer-os');
    expect(
      osResults.some((chunk) =>
        chunk.headingPath.some((h) => h === '维护方式' || h === '上传前检查'),
      ),
    ).toBe(false);

    const orgResults = selectTopChunks([], realRuntimeChunks, {
      limit: 4,
      minScore: 0.15,
      query: '华科计算机组成原理实验参考资源包',
    });
    expect(orgResults[0]?.url).toBe('/materials/computer-organization');
    expect(orgResults[0]?.text).toContain(
      '/materials/computer-organization/hust-experiment-resources.zip',
    );

    const electiveResults = selectTopChunks([], realRuntimeChunks, {
      limit: 4,
      minScore: 0.15,
      query: '大学美学通识选修课是谁教的多少学分',
    });
    expect(
      electiveResults.some((chunk) => getChunkHref(chunk) === '/course/xk#通识教育选修课'),
    ).toBe(true);
    expect(electiveResults.some((chunk) => chunk.text.includes('杨红旗'))).toBe(true);
  });

  it('discovers event/competition pages such as 蓝桥杯 and surfaces待核验 trust warnings when needs-review (P1-2)', async () => {
    const lanqiaoResults = selectTopChunks([], realRuntimeChunks, {
      limit: 4,
      minScore: 0.15,
      query: '蓝桥杯怎么报名',
    });
    expect(lanqiaoResults.length).toBeGreaterThan(0);
    expect(lanqiaoResults.some((chunk) => chunk.url === '/events/lanqiao')).toBe(true);

    // Verify end-to-end needs-review warning activation on any needs-review event page in the corpus.
    const needsReviewEvent = realRuntimeChunks.find(
      (chunk) => chunk.url.startsWith('/events/') && chunk.status === 'needs-review',
    );
    expect(needsReviewEvent).toBeDefined();

    const answer = await createAssistantAnswer(
      { message: `${needsReviewEvent!.title}怎么报名` },
      {
        chunks: realRuntimeChunks,
        complete: async () =>
          `本站已收录 [${needsReviewEvent!.title}](${needsReviewEvent!.url})，当前为待核验状态。`,
        embed: async () => [0, 0],
      },
    );
    expect(answer.sources.some((source) => source.url === needsReviewEvent!.url)).toBe(true);
    expect(answer.warnings).toContain('引用了待核验页面，关键信息需要结合公开来源确认');
    expect(answer.answer).toContain('待核验');
  });

  it('ranks /services/transfer-major #1 for major-specific transfer queries ahead of ### 软件工程 / 网络空间安全 / 计算机科学与技术 sections (P1-3)', () => {
    // Simulate realistic dense similarity where /services/transfer-major is highest [0.96, 0.28],
    // while competing major pages (/organization/, /course/*, /teacher/jys) also have high similarity [0.92, 0.39].
    const simulatedChunks = toRuntimeChunks(
      realRuntimeChunks.map((chunk) => {
        if (chunk.url === '/services/transfer-major') {
          return { ...chunk, embedding: [0.96, 0.28] };
        }
        if (
          chunk.url === '/organization/' ||
          chunk.url.startsWith('/course/') ||
          chunk.url === '/teacher/jys'
        ) {
          return { ...chunk, embedding: [0.92, 0.39] };
        }
        return { ...chunk, embedding: [0.3, 0.95] };
      }),
    );

    const queries = ['怎么转到软件工程', '转专业到网络空间安全', '怎么转到计算机科学与技术'];

    for (const query of queries) {
      // Check both hybrid search and keyword-only search
      const hybridResults = selectTopChunks([1, 0], simulatedChunks, {
        limit: 4,
        minScore: 0.15,
        query,
      });
      expect(hybridResults[0]?.url, `hybrid top-1 for "${query}"`).toBe('/services/transfer-major');

      const lexicalOnlyResults = selectTopChunks([], simulatedChunks, {
        limit: 4,
        minScore: 0.15,
        query,
      });
      expect(lexicalOnlyResults[0]?.url, `lexical top-1 for "${query}"`).toBe(
        '/services/transfer-major',
      );
    }
  });

  it('refuses off-topic questions like weather and movie recommendations without calling LLM (P1-4)', async () => {
    for (const offTopic of ['今天天气怎么样', '推荐一部好看的电影']) {
      let llmCalled = false;
      const result = await createAssistantAnswer(
        { message: offTopic },
        {
          chunks: realRuntimeChunks,
          complete: async () => {
            llmCalled = true;
            return '不应调用';
          },
          // Even with background embedding noise (0.22 > defaultMinScore 0.15), off-topic queries are refused.
          embed: async () => [0.22, 0.975],
        },
      );

      expect(llmCalled, `LLM should not be called for "${offTopic}"`).toBe(false);
      expect(result.answer).toContain('没有找到足够相关的依据');
      expect(result.sources).toEqual([]);
    }
  });
});
