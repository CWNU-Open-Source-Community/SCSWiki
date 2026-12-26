import { toRuntimeChunks, type IndexedChunk, type RuntimeChunk } from './rag';

export type AssistantIndexFile = {
  version: 1;
  createdAt: string;
  gitCommit?: string;
  embeddingDimensions?: number;
  embeddingModel: string;
  chunkCount: number;
  chunks: IndexedChunk[];
};

export type AssistantIndexInfo = Omit<AssistantIndexFile, 'chunks' | 'gitCommit'> & {
  embeddingDimensions: number | null;
  gitCommit: string | null;
};

export type AssistantIndexError = {
  code: string;
  message: string;
};

export type AssistantIndexExpectations = {
  expectedEmbeddingDimensions: number;
  expectedEmbeddingModel: string;
};

export function prepareAssistantIndex(
  index: AssistantIndexFile,
  expectations: AssistantIndexExpectations,
): {
  chunks: RuntimeChunk[];
  error: AssistantIndexError | null;
  info: AssistantIndexInfo;
} {
  const chunks = toRuntimeChunks(
    index.chunks
      .filter((chunk) => chunk.status === 'active' || chunk.status === 'needs-review')
      .map(normalizeIndexedChunk),
  );
  const actualDimensions = inferEmbeddingDimensions(index, chunks);
  const gitCommit =
    typeof index.gitCommit === 'string' && index.gitCommit.trim() ? index.gitCommit.trim() : null;
  const info: AssistantIndexInfo = {
    chunkCount: index.chunkCount,
    createdAt: index.createdAt,
    embeddingDimensions: actualDimensions,
    embeddingModel: index.embeddingModel,
    gitCommit,
    version: index.version,
  };
  const dimensions = new Set(chunks.map((chunk) => chunk.embedding.length));

  if (index.version !== 1) {
    return {
      chunks: [],
      error: {
        code: 'index_version_unsupported',
        message: `智能助手索引版本（v${index.version}）不受支持，请重新生成索引。`,
      },
      info,
    };
  }

  if (index.embeddingModel !== expectations.expectedEmbeddingModel) {
    return {
      chunks: [],
      error: {
        code: 'index_embedding_model_mismatch',
        message:
          `智能助手索引由模型 ${index.embeddingModel} 构建，` +
          `但当前服务配置为 ${expectations.expectedEmbeddingModel}，请重新运行 pnpm assistant:index。`,
      },
      info,
    };
  }

  if (dimensions.size > 1) {
    return {
      chunks: [],
      error: {
        code: 'index_embedding_dimensions_inconsistent',
        message: '智能助手索引包含维度不一致的向量数据，请重新生成索引。',
      },
      info,
    };
  }

  if (actualDimensions !== null && actualDimensions !== expectations.expectedEmbeddingDimensions) {
    return {
      chunks: [],
      error: {
        code: 'index_embedding_dimensions_mismatch',
        message:
          `智能助手索引向量为 ${actualDimensions} 维，` +
          `但当前服务配置为 ${expectations.expectedEmbeddingDimensions} 维，请重新运行 pnpm assistant:index。`,
      },
      info,
    };
  }

  return {
    chunks,
    error: null,
    info,
  };
}

function inferEmbeddingDimensions(index: AssistantIndexFile, chunks: RuntimeChunk[]) {
  if (typeof index.embeddingDimensions === 'number' && index.embeddingDimensions > 0) {
    return index.embeddingDimensions;
  }

  return chunks[0]?.embedding.length ?? null;
}

function normalizeIndexedChunk(chunk: IndexedChunk): IndexedChunk {
  const anchor = typeof chunk.anchor === 'string' ? chunk.anchor.trim().replace(/^#+/, '') : '';

  if (anchor) {
    return {
      ...chunk,
      anchor,
    };
  }

  if (!('anchor' in chunk)) {
    return chunk;
  }

  const { anchor: _unused, ...rest } = chunk;
  return rest;
}
