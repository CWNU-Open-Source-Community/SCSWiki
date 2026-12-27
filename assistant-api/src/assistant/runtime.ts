import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { resolveClientIp } from './client-ip';
import { defaultAllowedOrigins } from '../env';
import type { KnowledgeOverlay } from '../knowledge/overlay';
import {
  AssistantDependencyError,
  AssistantInputError,
  buildExtractiveFallback,
  createAssistantAnswer,
  createMarkdownStreamSanitizer,
  ensureAnswerLinks,
  prepareAssistantGeneration,
  sanitizeAnswerMarkdown,
  type ModelMessage,
  type RuntimeChunk,
} from '../rag';
import {
  prepareAssistantIndex,
  type AssistantIndexError,
  type AssistantIndexFile,
  type AssistantIndexInfo,
} from '../index-file';
import {
  createChatCompletionClient,
  createEmbeddingClient,
  type ChatStreamCallOptions,
} from '../model-client';

type RateLimitBucket = {
  count: number;
  resetAt: number;
};

type DailyUsageBucket = {
  count: number;
  dayKey: string;
};

class PayloadTooLargeError extends Error {
  constructor() {
    super('请求内容过大，请精简提问内容。');
    this.name = 'PayloadTooLargeError';
  }
}

export type BotTimeoutOptions = {
  embedTimeoutMs?: number;
  generationBudgetMs?: number;
  totalBudgetMs?: number;
};

export type AssistantApiServerOptions = {
  allowedOrigins?: Iterable<string>;
  trustedProxies?: readonly string[];
  overlay?: KnowledgeOverlay;
  botTimeouts?: BotTimeoutOptions;
  chatApiKey?: string;
  chatDisableThinking?: boolean;
  chatEndpoint?: string;
  chatModel?: string;
  chatReasoningEffort?: string;
  complete?: (messages: ModelMessage[]) => Promise<string>;
  completeStream?: (
    messages: ModelMessage[],
    onDelta: (delta: string) => void,
    options?: ChatStreamCallOptions,
  ) => Promise<void>;
  dailyCap?: number;
  embed?: (input: string) => Promise<number[]>;
  embeddingApiKey?: string;
  embeddingBatchSize?: number;
  embeddingDimensions?: number;
  embeddingEndpoint?: string;
  embeddingModel?: string;
  embeddingRetries?: number;
  embeddingTimeoutMs?: number;
  indexPath?: string;
  maxBodyBytes?: number;
  maxTokens?: number;
  now?: () => number;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  streamIdleTimeoutMs?: number;
};

const modelDegradedWarning = '生成模型服务暂时不可用，已降级展示站内原文摘录';

export async function createAssistantRuntime(options: AssistantApiServerOptions = {}) {
  const chatEndpoint =
    options.chatEndpoint ??
    (process.env.SCS_ASSISTANT_CHAT_URL?.trim() || undefined) ??
    'https://api.deepseek.com/chat/completions';
  const chatModel =
    options.chatModel ??
    (process.env.SCS_ASSISTANT_CHAT_MODEL?.trim() || undefined) ??
    'deepseek-v4-flash';
  const chatApiKey =
    options.chatApiKey ?? (process.env.SCS_ASSISTANT_CHAT_API_KEY?.trim() || undefined) ?? '';
  const chatDisableThinking =
    options.chatDisableThinking ?? readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING');
  const chatReasoningEffort =
    options.chatReasoningEffort ??
    (process.env.SCS_ASSISTANT_CHAT_REASONING_EFFORT?.trim() || undefined);
  const embeddingEndpoint =
    options.embeddingEndpoint ??
    (process.env.SCS_ASSISTANT_EMBEDDING_URL?.trim() || undefined) ??
    'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings';
  const embeddingModel =
    options.embeddingModel ??
    (process.env.SCS_ASSISTANT_EMBEDDING_MODEL?.trim() || undefined) ??
    'text-embedding-v4';
  const embeddingApiKey =
    options.embeddingApiKey ??
    (process.env.SCS_ASSISTANT_EMBEDDING_API_KEY?.trim() || undefined) ??
    '';
  const embeddingDimensions =
    options.embeddingDimensions ?? readNumberEnv('SCS_ASSISTANT_EMBEDDING_DIMENSIONS', 1024);
  const embeddingBatchSize =
    options.embeddingBatchSize ?? readNumberEnv('SCS_ASSISTANT_EMBEDDING_BATCH_SIZE', 10);
  const embeddingTimeoutMs =
    options.embeddingTimeoutMs ?? readNumberEnv('SCS_ASSISTANT_EMBEDDING_TIMEOUT_MS', 30_000);
  const embeddingRetries =
    options.embeddingRetries ?? readNonNegativeNumberEnv('SCS_ASSISTANT_EMBEDDING_RETRIES', 1);
  const streamIdleTimeoutMs =
    options.streamIdleTimeoutMs ?? readNumberEnv('SCS_ASSISTANT_STREAM_IDLE_TIMEOUT_MS', 30_000);
  const resolvedIndexPath = path.resolve(
    options.indexPath ??
      (process.env.SCS_ASSISTANT_INDEX_PATH?.trim() || undefined) ??
      'assistant-data/scswiki-rag-index.json',
  );
  const allowedOrigins = new Set(
    options.allowedOrigins ??
      (process.env.SCS_ASSISTANT_ALLOWED_ORIGINS?.trim()
        ? process.env.SCS_ASSISTANT_ALLOWED_ORIGINS.split(',')
            .map((origin) => origin.trim())
            .filter(Boolean)
        : defaultAllowedOrigins),
  );
  const rateLimitWindowMs =
    options.rateLimitWindowMs ?? readNumberEnv('SCS_ASSISTANT_RATE_LIMIT_WINDOW_MS', 60_000);
  const rateLimitMax = options.rateLimitMax ?? readNumberEnv('SCS_ASSISTANT_RATE_LIMIT_MAX', 10);
  const dailyCap =
    options.dailyCap ??
    readNumberEnv('ASSISTANT_DAILY_CAP', readNumberEnv('SCS_ASSISTANT_DAILY_CAP', 5000));
  const maxTokens = options.maxTokens ?? readNumberEnv('SCS_ASSISTANT_MAX_TOKENS', 2048);
  const maxBodyBytes = options.maxBodyBytes ?? 64 * 1024;
  const now = options.now ?? Date.now;

  let runtimeChunks: RuntimeChunk[] = [];
  let indexInfo: AssistantIndexInfo | null = null;
  let indexError: AssistantIndexError | null = null;
  let lastReloadError: AssistantIndexError | null = null;
  let indexSignature = '';

  const rateLimits = new Map<string, RateLimitBucket>();
  let dailyUsage: DailyUsageBucket = {
    count: 0,
    dayKey: getShanghaiDayKey(now()),
  };

  const chatClient = createChatCompletionClient({
    apiKey: chatApiKey,
    disableThinking: chatDisableThinking,
    endpoint: chatEndpoint,
    maxTokens,
    model: chatModel,
    reasoningEffort: chatReasoningEffort,
    streamIdleTimeoutMs,
  });
  const embeddingClient = createEmbeddingClient({
    apiKey: embeddingApiKey,
    batchSize: embeddingBatchSize,
    dimensions: embeddingDimensions,
    endpoint: embeddingEndpoint,
    maxRetries: embeddingRetries,
    model: embeddingModel,
    timeoutMs: embeddingTimeoutMs,
  });

  const createEmbedding = options.embed ?? ((input: string) => embeddingClient.embed(input));
  const createCompletion =
    options.complete ?? ((messages: ModelMessage[]) => chatClient.complete(messages));
  const createCompletionStream =
    options.completeStream ??
    ((
      messages: ModelMessage[],
      onDelta: (delta: string) => void,
      streamOptions?: ChatStreamCallOptions,
    ) => chatClient.completeStream(messages, onDelta, streamOptions));

  const botTimeouts = {
    embedTimeoutMs: options.botTimeouts?.embedTimeoutMs ?? 2_500,
    generationBudgetMs: options.botTimeouts?.generationBudgetMs ?? 15_000,
    totalBudgetMs: options.botTimeouts?.totalBudgetMs ?? 16_000,
  };
  const botChat = createChatCompletionClient({
    apiKey: chatApiKey,
    disableThinking: chatDisableThinking,
    endpoint: chatEndpoint,
    model: chatModel,
    maxTokens: 360,
    reasoningEffort: chatReasoningEffort,
    streamIdleTimeoutMs: 14_000,
    requestTimeoutMs: 16_000,
  });
  async function botComplete(
    messages: ModelMessage[],
    signal: AbortSignal,
    onDelta: (delta: string) => void,
    maxTokens = 360,
  ) {
    if (options.complete && !options.completeStream) return options.complete(messages);
    let result = '';
    await (options.completeStream ?? botChat.completeStream)(
      messages,
      (delta) => {
        result += delta;
        onDelta(delta);
      },
      { maxTokens, signal },
    );
    return result;
  }
  function botEmbed(input: string, signal: AbortSignal) {
    if (options.embed) return options.embed(input);
    const client = createEmbeddingClient({
      apiKey: embeddingApiKey,
      endpoint: embeddingEndpoint,
      model: embeddingModel,
      batchSize: 1,
      dimensions: embeddingDimensions,
      timeoutMs: botTimeouts.embedTimeoutMs,
      maxRetries: 0,
      fetchImpl: (url, init) =>
        fetch(url, {
          ...init,
          signal: AbortSignal.any([signal, AbortSignal.timeout(botTimeouts.embedTimeoutMs)]),
        }),
    });
    return client.embed(input);
  }
  const effectiveChunks = () => options.overlay?.effectiveChunks() ?? runtimeChunks;
  await loadIndex(false);

  async function handleRequest(request: IncomingMessage, response: ServerResponse) {
    const corsOrigin = getAllowedCorsOrigin(request);

    if (corsOrigin === false) {
      sendJson(response, 403, {
        error: { code: 'origin_not_allowed', message: '当前来源未被允许访问智能助手接口。' },
      });
      return;
    }

    if (request.method === 'OPTIONS') {
      sendOptions(response, corsOrigin);
      return;
    }

    if (request.method === 'GET' && request.url === '/health') {
      sendJson(
        response,
        200,
        {
          api: {
            ok: true,
          },
          llm: {
            endpoint: chatEndpoint,
            model: chatModel,
          },
          embedding: {
            dimensions: embeddingDimensions,
            endpoint: embeddingEndpoint,
            model: embeddingModel,
          },
          index: {
            loaded: runtimeChunks.length > 0,
            path: resolvedIndexPath,
            chunks: runtimeChunks.length,
            gitCommit: indexInfo?.gitCommit ?? null,
            createdAt: indexInfo?.createdAt ?? null,
            embeddingDimensions: indexInfo?.embeddingDimensions ?? null,
            embeddingModel: indexInfo?.embeddingModel ?? null,
            error: indexError,
            lastReloadError,
          },
        },
        corsOrigin,
      );
      return;
    }

    if (request.method === 'POST' && request.url === '/api/assistant/chat') {
      await handleChat(request, response, corsOrigin);
      return;
    }

    sendJson(
      response,
      404,
      { error: { code: 'not_found', message: '请求的接口不存在。' } },
      corsOrigin,
    );
  }

  async function handleChat(
    request: IncomingMessage,
    response: ServerResponse,
    corsOrigin: string | null,
  ) {
    const currentNow = now();
    const clientId = resolveClientIp(
      request.socket.remoteAddress,
      request.headers['x-forwarded-for'],
      options.trustedProxies,
    );

    if (!consumeRateLimit(clientId, currentNow)) {
      sendJson(
        response,
        429,
        { error: { code: 'rate_limited', message: '请求过于频繁，请稍后再试。' } },
        corsOrigin,
      );
      return;
    }

    if (!consumeDailyCap(currentNow)) {
      sendJson(
        response,
        429,
        {
          error: {
            code: 'daily_cap_exceeded',
            message: '今日智能助手问答次数已达上限，请明天再试。',
          },
        },
        corsOrigin,
      );
      return;
    }

    await reloadIndexIfChanged();

    if (indexError && runtimeChunks.length === 0) {
      sendJson(response, 503, { error: indexError }, corsOrigin);
      return;
    }

    if (runtimeChunks.length === 0) {
      sendJson(
        response,
        503,
        {
          error: {
            code: 'index_unavailable',
            message: '智能助手知识库索引暂不可用，请稍后再试。',
          },
        },
        corsOrigin,
      );
      return;
    }

    let body: unknown;

    try {
      body = JSON.parse(await readBody(request, maxBodyBytes));
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendJson(
          response,
          413,
          { error: { code: 'payload_too_large', message: error.message } },
          corsOrigin,
        );
        return;
      }

      sendJson(
        response,
        400,
        { error: { code: 'invalid_json', message: '请求体格式无效，请发送合法的 JSON。' } },
        corsOrigin,
      );
      return;
    }

    if (
      request.headers.accept?.includes('text/event-stream') ||
      getBodyProperty(body, 'stream') === true
    ) {
      await handleChatStream(request, body, response, corsOrigin);
      return;
    }

    try {
      const result = await createAssistantAnswer(
        {
          history: getBodyProperty(body, 'history'),
          message: getBodyProperty(body, 'message'),
        },
        {
          chunks: effectiveChunks(),
          complete: createCompletion,
          embed: createEmbedding,
        },
      );

      sendJson(response, 200, result, corsOrigin);
    } catch (error) {
      if (error instanceof AssistantInputError || error instanceof AssistantDependencyError) {
        sendJson(
          response,
          error.statusCode,
          {
            error: {
              code: error.code,
              message: error.message,
            },
          },
          corsOrigin,
        );
        return;
      }

      sendJson(
        response,
        500,
        { error: { code: 'internal_error', message: '智能助手服务暂时出错，请稍后再试。' } },
        corsOrigin,
      );
    }
  }

  async function handleChatStream(
    request: IncomingMessage,
    body: unknown,
    response: ServerResponse,
    corsOrigin: string | null,
  ) {
    const streamAbortController = new AbortController();
    let clientDisconnected = false;

    const onClientDisconnect = () => {
      if (clientDisconnected) {
        return;
      }
      clientDisconnected = true;
      streamAbortController.abort();
    };

    const onResponseClose = () => {
      if (!response.writableEnded) {
        onClientDisconnect();
      }
    };

    request.on('aborted', onClientDisconnect);
    response.on('close', onResponseClose);

    startSse(response, corsOrigin);

    try {
      writeSse(response, 'status', { message: 'retrieving' });

      const prepared = await prepareAssistantGeneration(
        {
          history: getBodyProperty(body, 'history'),
          message: getBodyProperty(body, 'message'),
        },
        {
          chunks: effectiveChunks(),
          embed: createEmbedding,
        },
      );

      if (clientDisconnected) {
        return;
      }

      if (prepared.earlyAnswer) {
        writeSse(response, 'delta', { delta: prepared.earlyAnswer.answer });
        writeSse(response, 'done', {
          sources: prepared.earlyAnswer.sources,
          warnings: prepared.earlyAnswer.warnings,
        });
        return;
      }

      let emittedModelContent = '';
      const streamSanitizer = createMarkdownStreamSanitizer(prepared.allowedLinks);

      if (prepared.warnings.length > 0) {
        writeSse(response, 'delta', {
          delta: `可信度提醒：${prepared.warnings.join('；')}\n\n`,
        });
      }

      writeSse(response, 'status', { message: 'generating' });

      let streamFailed = false;

      try {
        await createCompletionStream(
          prepared.modelMessages,
          (delta) => {
            if (clientDisconnected) {
              return;
            }

            const cleanDelta = streamSanitizer.push(sanitizeStreamDelta(delta));

            if (!cleanDelta) {
              return;
            }

            emittedModelContent += cleanDelta;
            writeSse(response, 'delta', { delta: cleanDelta });
          },
          { signal: streamAbortController.signal },
        );

        const trailingClean = streamSanitizer.flush();
        if (trailingClean && !clientDisconnected) {
          emittedModelContent += trailingClean;
          writeSse(response, 'delta', { delta: trailingClean });
        }
      } catch {
        if (clientDisconnected) {
          return;
        }

        const trailingClean = streamSanitizer.flush();
        if (trailingClean) {
          emittedModelContent += trailingClean;
          writeSse(response, 'delta', { delta: trailingClean });
        }

        if (emittedModelContent.trim().length > 0) {
          throw new AssistantDependencyError('model_unavailable', '生成模型响应中断，请稍后再试。');
        }

        streamFailed = true;
      }

      if (clientDisconnected) {
        return;
      }

      const finalWarnings = streamFailed
        ? uniqueWarnings([modelDegradedWarning, ...prepared.warnings])
        : prepared.warnings;

      if (!emittedModelContent.trim()) {
        const rawFallback = buildExtractiveFallback(prepared.chunks, {
          reason: streamFailed ? 'model_unavailable' : 'empty_answer',
        });
        const cleanFallback = sanitizeAnswerMarkdown(rawFallback, prepared.allowedLinks);
        emittedModelContent += cleanFallback;
        writeSse(response, 'delta', {
          delta: cleanFallback,
        });
      }

      const linkedContent = ensureAnswerLinks(emittedModelContent, prepared.sources);

      if (linkedContent.length > emittedModelContent.length) {
        writeSse(response, 'delta', {
          delta: linkedContent.slice(emittedModelContent.length),
        });
      }

      writeSse(response, 'done', {
        sources: prepared.sources,
        warnings: finalWarnings,
      });
    } catch (error) {
      if (clientDisconnected) {
        return;
      }

      const statusError =
        error instanceof AssistantInputError || error instanceof AssistantDependencyError
          ? error
          : new AssistantDependencyError(
              'internal_error',
              '智能助手服务暂时出错，请稍后再试。',
              500,
            );

      writeSse(response, 'error', {
        code: statusError.code,
        message: statusError.message,
      });
    } finally {
      request.off('aborted', onClientDisconnect);
      response.off('close', onResponseClose);
      if (!response.writableEnded) {
        response.end();
      }
    }
  }

  async function loadIndex(isHotReload: boolean) {
    const hasHealthyOldIndex = isHotReload && runtimeChunks.length > 0;

    try {
      const stats = await fs.stat(resolvedIndexPath);
      const nextSignature = `${stats.mtimeMs}:${stats.size}:${stats.ino}`;
      const raw = await fs.readFile(resolvedIndexPath, 'utf8');
      const index = JSON.parse(raw) as AssistantIndexFile;
      const prepared = prepareAssistantIndex(index, {
        expectedEmbeddingDimensions: embeddingDimensions,
        expectedEmbeddingModel: embeddingModel,
      });

      if (prepared.error) {
        if (hasHealthyOldIndex) {
          indexSignature = nextSignature;
          lastReloadError = prepared.error;
          console.warn(
            `Assistant index reload failed, keeping existing index (${runtimeChunks.length} chunks): ${prepared.error.message}`,
          );
          return;
        }

        runtimeChunks = [];
        indexInfo = prepared.info;
        indexError = prepared.error;
        lastReloadError = null;
        indexSignature = nextSignature;
        console.warn(`Assistant index is not usable: ${prepared.error.message}`);
        return;
      }

      if (prepared.chunks.length === 0 && hasHealthyOldIndex) {
        indexSignature = nextSignature;
        lastReloadError = {
          code: 'index_empty_reload_rejected',
          message: '新索引不包含任何有效分块，已保留旧索引继续提供服务。',
        };
        console.warn(lastReloadError.message);
        return;
      }

      runtimeChunks = prepared.chunks;
      indexInfo = prepared.info;
      options.overlay?.setBase(runtimeChunks, indexInfo);
      indexError = null;
      lastReloadError = null;
      indexSignature = nextSignature;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      if (hasHealthyOldIndex) {
        lastReloadError = {
          code: 'index_reload_failed',
          message: `索引热重载失败，已保留旧索引继续服务：${errorMessage}`,
        };
        console.warn(lastReloadError.message);
        return;
      }

      runtimeChunks = [];
      indexInfo = null;
      indexError = null;
      lastReloadError = null;
      indexSignature = '';
      console.warn(`Assistant index is not loaded: ${errorMessage}`);
    }
  }

  async function reloadIndexIfChanged() {
    try {
      const stats = await fs.stat(resolvedIndexPath);
      const currentSignature = `${stats.mtimeMs}:${stats.size}:${stats.ino}`;

      if (currentSignature !== indexSignature) {
        await loadIndex(true);
      }
    } catch {
      if (indexSignature !== '') {
        await loadIndex(true);
        indexSignature = '';
      }
    }
  }

  function pruneExpiredRateLimits(currentNow: number) {
    for (const [key, bucket] of rateLimits) {
      if (bucket.resetAt <= currentNow) {
        rateLimits.delete(key);
      }
    }
  }

  function consumeRateLimit(clientId: string, currentNow: number) {
    pruneExpiredRateLimits(currentNow);
    const current = rateLimits.get(clientId);

    if (!current || current.resetAt <= currentNow) {
      rateLimits.set(clientId, {
        count: 1,
        resetAt: currentNow + rateLimitWindowMs,
      });
      return true;
    }

    if (current.count >= rateLimitMax) {
      return false;
    }

    current.count += 1;
    return true;
  }

  function consumeDailyCap(currentNow: number) {
    const dayKey = getShanghaiDayKey(currentNow);

    if (dailyUsage.dayKey !== dayKey) {
      dailyUsage = {
        count: 0,
        dayKey,
      };
    }

    if (dailyUsage.count >= dailyCap) {
      return false;
    }

    dailyUsage.count += 1;
    return true;
  }

  function getAllowedCorsOrigin(request: IncomingMessage) {
    const origin = request.headers.origin;

    if (!origin) {
      return null;
    }

    return allowedOrigins.has(origin) ? origin : false;
  }

  return {
    getDailyUsageCount: () => dailyUsage.count,
    getRateLimitStoreSize: () => rateLimits.size,
    loadIndex: () => loadIndex(false),
    reloadIndexIfChanged,
    handleRequest,
    effectiveChunks,
    embed: createEmbedding,
    complete: createCompletion,
    botEmbed,
    botComplete,
    botTimeouts,
    indexInfo: (): AssistantIndexInfo | null => indexInfo,
    baseCount: () => runtimeChunks.length,
    consumeDailyCap: (time = now()) => consumeDailyCap(time),
  };
}

async function readBody(request: IncomingMessage, maxBytes = 64 * 1024) {
  const chunks: Buffer[] = [];
  let length = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += buffer.length;

    if (length > maxBytes) {
      throw new PayloadTooLargeError();
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function sendOptions(response: ServerResponse, corsOrigin: string | null) {
  applyCors(response, corsOrigin);
  response.writeHead(204, {
    'access-control-allow-headers': 'accept,content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-max-age': '86400',
  });
  response.end();
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  corsOrigin: string | null = null,
) {
  applyCors(response, corsOrigin);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
  });
  response.end(JSON.stringify(body));
}

function applyCors(response: ServerResponse, corsOrigin: string | null) {
  response.setHeader('vary', 'origin');

  if (corsOrigin) {
    response.setHeader('access-control-allow-origin', corsOrigin);
  }
}

function startSse(response: ServerResponse, corsOrigin: string | null) {
  applyCors(response, corsOrigin);
  response.writeHead(200, {
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'content-type': 'text/event-stream; charset=utf-8',
    'x-accel-buffering': 'no',
  });
  response.flushHeaders?.();
}

function writeSse(response: ServerResponse, event: string, data: unknown) {
  if (response.writableEnded || response.destroyed) {
    return;
  }
  response.write(`event: ${event}\n`);
  response.write(`data: ${JSON.stringify(data)}\n\n`);
}

function sanitizeStreamDelta(delta: string) {
  return delta.replace(/<\/?think>/gi, '');
}

function getShanghaiDayKey(timestampMs: number) {
  const shanghaiMs = timestampMs + 8 * 60 * 60 * 1000;
  return new Date(shanghaiMs).toISOString().slice(0, 10);
}

function uniqueWarnings(warnings: string[]) {
  return [...new Set(warnings)];
}

function readNumberEnv(name: string, fallback: number) {
  const value = Number(process.env[name]?.trim() || undefined);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readNonNegativeNumberEnv(name: string, fallback: number) {
  const value = Number(process.env[name]?.trim() || undefined);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function readOptionalBooleanEnv(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean | undefined {
  const value = env[name]?.trim().toLowerCase();

  if (value === 'true' || value === '1') {
    return true;
  }

  if (value === 'false' || value === '0') {
    return false;
  }

  return undefined;
}

function getBodyProperty(body: unknown, key: string) {
  if (!body || typeof body !== 'object') {
    return undefined;
  }

  return Reflect.get(body, key);
}

export type AssistantRuntime = Awaited<ReturnType<typeof createAssistantRuntime>>;
