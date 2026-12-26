import { describe, expect, it } from 'vitest';
import { prepareAssistantIndex, type AssistantIndexFile } from '../../assistant-api/src/index-file';

function makeIndex(overrides: Partial<AssistantIndexFile> = {}): AssistantIndexFile {
  return {
    chunkCount: 1,
    chunks: [
      {
        category: 'campus',
        content_type: 'verified',
        description: '说明',
        embedding: [1, 0],
        file: 'docs/start/faq.md',
        headingPath: ['常见问题'],
        id: 'chunk-1',
        sources: [],
        status: 'active',
        text: '正文',
        title: '常见问题',
        url: '/start/faq',
      },
    ],
    createdAt: '2026-07-07T00:00:00.000Z',
    embeddingDimensions: 2,
    embeddingModel: 'text-embedding-v4',
    gitCommit: '93042ed',
    version: 1,
    ...overrides,
  };
}

describe('assistant index validation', () => {
  it('accepts an index built with the configured embedding model and dimensions and exposes gitCommit', () => {
    const result = prepareAssistantIndex(makeIndex(), {
      expectedEmbeddingDimensions: 2,
      expectedEmbeddingModel: 'text-embedding-v4',
    });

    expect(result.error).toBeNull();
    expect(result.chunks).toHaveLength(1);
    expect(result.info.embeddingDimensions).toBe(2);
    expect(result.info.gitCommit).toBe('93042ed');
  });

  it('normalizes missing gitCommit to null', () => {
    const result = prepareAssistantIndex(makeIndex({ gitCommit: undefined }), {
      expectedEmbeddingDimensions: 2,
      expectedEmbeddingModel: 'text-embedding-v4',
    });

    expect(result.error).toBeNull();
    expect(result.info.gitCommit).toBeNull();
  });

  it('rejects an index built with a different embedding model', () => {
    const result = prepareAssistantIndex(makeIndex({ embeddingModel: 'bge-m3' }), {
      expectedEmbeddingDimensions: 2,
      expectedEmbeddingModel: 'text-embedding-v4',
    });

    expect(result.error?.code).toBe('index_embedding_model_mismatch');
    expect(result.chunks).toEqual([]);
  });

  it('rejects an index with different embedding dimensions', () => {
    const result = prepareAssistantIndex(makeIndex({ embeddingDimensions: 3 }), {
      expectedEmbeddingDimensions: 2,
      expectedEmbeddingModel: 'text-embedding-v4',
    });

    expect(result.error?.code).toBe('index_embedding_dimensions_mismatch');
    expect(result.chunks).toEqual([]);
  });

  it('keeps active and needs-review discovery chunks while dropping draft and archived chunks', () => {
    const activeChunk = makeIndex().chunks[0];
    const result = prepareAssistantIndex(
      makeIndex({
        chunkCount: 4,
        chunks: [
          activeChunk,
          {
            ...activeChunk,
            id: 'chunk-needs-review',
            status: 'needs-review',
            text: '蓝桥杯全国大学生软件和信息技术大赛\n页面状态：待核验',
            url: '/events/lanqiao',
          },
          {
            ...activeChunk,
            id: 'chunk-draft',
            status: 'draft',
            text: '草稿不应进入检索。',
          },
          {
            ...activeChunk,
            id: 'chunk-archived',
            status: 'archived',
            text: '归档内容不应进入检索。',
          },
        ],
      }),
      {
        expectedEmbeddingDimensions: 2,
        expectedEmbeddingModel: 'text-embedding-v4',
      },
    );

    expect(result.error).toBeNull();
    expect(result.chunks.map((chunk) => chunk.id)).toEqual(['chunk-1', 'chunk-needs-review']);
  });

  it('preserves valid anchor metadata and omits empty anchors', () => {
    const activeChunk = makeIndex().chunks[0];
    const result = prepareAssistantIndex(
      makeIndex({
        chunkCount: 2,
        chunks: [
          {
            ...activeChunk,
            anchor: '王娴',
            id: 'chunk-with-anchor',
          },
          {
            ...activeChunk,
            anchor: '   ',
            id: 'chunk-empty-anchor',
          },
        ],
      }),
      {
        expectedEmbeddingDimensions: 2,
        expectedEmbeddingModel: 'text-embedding-v4',
      },
    );

    expect(result.error).toBeNull();
    expect(result.chunks.find((chunk) => chunk.id === 'chunk-with-anchor')?.anchor).toBe('王娴');
    expect(
      result.chunks.find((chunk) => chunk.id === 'chunk-empty-anchor')?.anchor,
    ).toBeUndefined();
  });
});
