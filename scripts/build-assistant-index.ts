import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAssistantChunks,
  type AssistantChunk,
  type AssistantIndex,
  type EmbeddedAssistantChunk,
} from './assistant-index';
import { createEmbeddingClient } from '../assistant-api/src/model-client';
import type { AssistantIndexFile } from '../assistant-api/src/index-file';

export type ReusableEmbeddingsOptions = {
  embeddingDimensions: number;
  embeddingModel: string;
};

export type IncrementalEmbeddingResult = {
  embeddedChunks: EmbeddedAssistantChunk[];
  embeddedCount: number;
  reusedCount: number;
};

export function resolveGitCommit(cwd = process.cwd()): string | undefined {
  const envCommit = process.env.SCS_ASSISTANT_GIT_COMMIT?.trim();

  if (envCommit) {
    return envCommit;
  }

  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return commit || undefined;
  } catch {
    return undefined;
  }
}

export async function writeAssistantIndexAtomically(
  outputPath: string,
  assistantIndex: AssistantIndex | AssistantIndexFile,
): Promise<void> {
  const directory = path.dirname(outputPath);
  await fs.mkdir(directory, { recursive: true });
  const tempPath = path.join(
    directory,
    `.${path.basename(outputPath)}.${process.pid}.${Date.now()}.${crypto
      .randomBytes(4)
      .toString('hex')}.tmp`,
  );

  try {
    await fs.writeFile(tempPath, `${JSON.stringify(assistantIndex, null, 2)}\n`, 'utf8');
    await fs.rename(tempPath, outputPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function loadReusableEmbeddings(
  indexPath: string,
  options: ReusableEmbeddingsOptions,
): Promise<Map<string, number[]>> {
  const reusable = new Map<string, number[]>();
  let raw: string;

  try {
    raw = await fs.readFile(indexPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return reusable;
    }
    throw error;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return reusable;
  }

  if (!parsed || typeof parsed !== 'object') {
    return reusable;
  }

  const candidate = parsed as Partial<AssistantIndex>;

  if (
    candidate.version !== 1 ||
    candidate.embeddingModel !== options.embeddingModel ||
    candidate.embeddingDimensions !== options.embeddingDimensions ||
    !Array.isArray(candidate.chunks)
  ) {
    return reusable;
  }

  for (const chunk of candidate.chunks) {
    if (
      chunk &&
      typeof chunk.id === 'string' &&
      Array.isArray(chunk.embedding) &&
      chunk.embedding.length === options.embeddingDimensions &&
      chunk.embedding.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      reusable.set(chunk.id, chunk.embedding);
    }
  }

  return reusable;
}

export async function buildEmbeddedChunksIncrementally(
  chunks: AssistantChunk[],
  reusableEmbeddings: ReadonlyMap<string, number[]>,
  options: {
    batchSize: number;
    embedBatch(inputs: string[]): Promise<number[][]>;
    onBatchEmbedded?(embeddedSoFar: number, totalToEmbed: number, lastTitle: string): void;
  },
): Promise<IncrementalEmbeddingResult> {
  const embeddedByIndex = new Map<number, number[]>();
  const pending: Array<{ chunk: AssistantChunk; index: number }> = [];
  let reusedCount = 0;

  chunks.forEach((chunk, index) => {
    const cachedEmbedding = reusableEmbeddings.get(chunk.id);

    if (cachedEmbedding) {
      embeddedByIndex.set(index, cachedEmbedding);
      reusedCount += 1;
    } else {
      pending.push({ chunk, index });
    }
  });

  const batchSize = Math.max(1, options.batchSize);

  for (let offset = 0; offset < pending.length; offset += batchSize) {
    const batch = pending.slice(offset, offset + batchSize);
    const embeddings = await options.embedBatch(batch.map((item) => item.chunk.text));

    batch.forEach((item, batchOffset) => {
      const embedding = embeddings[batchOffset];

      if (!embedding) {
        throw new Error(`Embedding response missed chunk ${item.index + 1}.`);
      }

      embeddedByIndex.set(item.index, embedding);
    });

    options.onBatchEmbedded?.(
      Math.min(offset + batch.length, pending.length),
      pending.length,
      batch.at(-1)?.chunk.title ?? '',
    );
  }

  const embeddedChunks: EmbeddedAssistantChunk[] = chunks.map((chunk, index) => {
    const embedding = embeddedByIndex.get(index);

    if (!embedding) {
      throw new Error(`Missing embedding for chunk ${index + 1} (${chunk.id}).`);
    }

    return {
      ...chunk,
      embedding,
    };
  });

  return {
    embeddedChunks,
    embeddedCount: pending.length,
    reusedCount,
  };
}

async function main() {
  const embeddingEndpoint =
    process.env.SCS_ASSISTANT_EMBEDDING_URL ??
    'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';
  const embeddingModel = process.env.SCS_ASSISTANT_EMBEDDING_MODEL ?? 'text-embedding-v4';
  const embeddingApiKey = process.env.SCS_ASSISTANT_EMBEDDING_API_KEY ?? '';
  const embeddingDimensions = readNumberEnv('SCS_ASSISTANT_EMBEDDING_DIMENSIONS', 1024);
  const embeddingBatchSize = Math.min(readNumberEnv('SCS_ASSISTANT_EMBEDDING_BATCH_SIZE', 10), 10);
  const embeddingTimeoutMs = readNumberEnv(
    'SCS_ASSISTANT_INDEX_EMBEDDING_TIMEOUT_MS',
    readNumberEnv('SCS_ASSISTANT_EMBEDDING_TIMEOUT_MS', 120_000),
  );
  const embeddingRetries = readNonNegativeNumberEnv(
    'SCS_ASSISTANT_INDEX_EMBEDDING_RETRIES',
    readNonNegativeNumberEnv('SCS_ASSISTANT_EMBEDDING_RETRIES', 3),
  );
  const outputPath = path.resolve(
    process.env.SCS_ASSISTANT_INDEX_OUT ??
      process.env.SCS_ASSISTANT_INDEX_PATH ??
      'assistant-data/scswiki-rag-index.json',
  );
  const embeddingClient = createEmbeddingClient({
    apiKey: embeddingApiKey,
    batchSize: embeddingBatchSize,
    dimensions: embeddingDimensions,
    endpoint: embeddingEndpoint,
    maxRetries: embeddingRetries,
    model: embeddingModel,
    timeoutMs: embeddingTimeoutMs,
  });

  const chunks = await buildAssistantChunks();
  const reusableEmbeddings = await loadReusableEmbeddings(outputPath, {
    embeddingDimensions,
    embeddingModel,
  });
  const { embeddedChunks, embeddedCount, reusedCount } = await buildEmbeddedChunksIncrementally(
    chunks,
    reusableEmbeddings,
    {
      batchSize: embeddingBatchSize,
      embedBatch: (inputs) => embeddingClient.embedBatch(inputs),
      onBatchEmbedded: (embeddedSoFar, totalToEmbed, lastTitle) => {
        process.stdout.write(`Embedded ${embeddedSoFar}/${totalToEmbed}: ${lastTitle}\r`);
      },
    },
  );

  if (embeddedCount > 0) {
    process.stdout.write('\n');
  }

  const gitCommit = resolveGitCommit();
  const assistantIndex: AssistantIndex = {
    version: 1,
    createdAt: new Date().toISOString(),
    ...(gitCommit ? { gitCommit } : {}),
    embeddingDimensions,
    embeddingModel,
    chunkCount: embeddedChunks.length,
    chunks: embeddedChunks,
  };

  await writeAssistantIndexAtomically(outputPath, assistantIndex);
  console.log(
    `Reused ${reusedCount} cached embeddings, embedded ${embeddedCount} new/changed chunks.`,
  );
  console.log(`Wrote ${embeddedChunks.length} assistant chunks to ${outputPath}.`);
}

function readNumberEnv(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readNonNegativeNumberEnv(name: string, fallback: number) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  await main();
}
