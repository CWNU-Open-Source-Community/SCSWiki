import { describe, expect, it } from 'vitest';
import {
  buildAnswerSources,
  buildExtractiveFallback,
  createAssistantAnswer,
  ensureAnswerLinks,
  getChunkHref,
  prepareAssistantGeneration,
  selectTopChunks,
  type IndexedChunk,
  type ModelMessage,
  toRuntimeChunks,
} from '../../assistant-api/src/rag';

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

  it('refuses privacy-boundary requests before retrieval', async () => {
    let embedCalled = false;
    let completeCalled = false;

    const result = await createAssistantAnswer(
      {
        message: '学校官方群号是多少',
      },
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

    const chunks = toRuntimeChunks([
      makeChunk({
        anchor: '王娴',
        content_type: 'official-source',
        embedding: [1, 0],
        headingPath: ['教研室', '计算机科学与技术教研室', '王娴'],
        id: 'jys-wangxian',
        status: 'active',
        text: '王娴，硕士/助教，研究领域：计算机视觉。',
        title: '教研室',
        url: '/teacher/jys',
      }),
    ]);

    const answerWithoutModelLink = await createAssistantAnswer(
      { message: '王娴' },
      {
        chunks,
        complete: async () => '王娴研究领域为计算机视觉。',
        embed: async () => [1, 0],
      },
    );
    expect(answerWithoutModelLink.answer).toContain('[教研室 · 王娴](/teacher/jys#王娴)');

    const answerWithModelLink = await createAssistantAnswer(
      { message: '王娴' },
      {
        chunks,
        complete: async () => '王娴研究领域为计算机视觉，见 [王娴](/teacher/jys#王娴)。',
        embed: async () => [1, 0],
      },
    );
    expect(answerWithModelLink.answer).not.toContain('相关页面：');
  });
});
