import type { ModelMessage } from './rag';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ChatContentPart =
  | { type: 'text'; text: string }
  | {
      type: 'image_url';
      image_url: {
        url: string;
        detail?: 'low' | 'high' | 'auto';
      };
    };

export type CompletionMessage =
  | ModelMessage
  | {
      role: 'user';
      content: string | ChatContentPart[];
    };

export type ChatClientOptions = {
  apiKey: string;
  disableThinking?: boolean;
  endpoint: string;
  fetchImpl?: FetchLike;
  maxTokens: number;
  model: string;
  reasoningEffort?: string;
  requestTimeoutMs?: number;
  responseFormat?: { type: 'json_object' | 'text' };
  streamIdleTimeoutMs?: number;
  temperature?: number;
};

export type ChatStreamCallOptions = {
  maxTokens?: number;
  signal?: AbortSignal;
  streamIdleTimeoutMs?: number;
};

export type EmbeddingClientOptions = {
  apiKey: string;
  batchSize: number;
  dimensions: number;
  endpoint: string;
  fetchImpl?: FetchLike;
  maxRetries?: number;
  model: string;
  timeoutMs?: number;
};

export type ReadEventStreamOptions = {
  controller?: AbortController;
  externalSignal?: AbortSignal;
  idleTimeoutMs?: number;
};

type ChatCompletionResponse = {
  choices?: Array<{
    delta?: {
      content?: string;
      reasoning_content?: string;
    };
    message?: {
      content?: string;
      reasoning_content?: string;
    };
  }>;
};

type EmbeddingResponse = {
  data?: Array<{
    embedding?: number[];
    index?: number;
  }>;
  embedding?: number[];
};

const defaultStreamIdleTimeoutMs = 30_000;

export function createChatCompletionClient(options: ChatClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const temperature = options.temperature ?? 0.2;
  const defaultIdleTimeout = options.streamIdleTimeoutMs ?? defaultStreamIdleTimeoutMs;
  const completeRequestTimeoutMs = options.requestTimeoutMs ?? 60_000;
  const streamRequestTimeoutMs = options.requestTimeoutMs ?? 90_000;
  const reasoningEffort = options.reasoningEffort?.trim() || undefined;
  const disableThinking = !reasoningEffort && options.disableThinking !== false;

  function buildChatRequestBody(messages: CompletionMessage[], maxTokens: number, stream = false) {
    return {
      max_tokens: maxTokens,
      messages,
      model: options.model,
      ...(stream ? { stream: true } : {}),
      temperature,
      ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
      ...(disableThinking ? { thinking: { type: 'disabled' } } : {}),
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    };
  }

  async function complete(messages: CompletionMessage[]) {
    const controller = new AbortController();
    let activeResponse: Response | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeoutGuard = new Promise<never>((_resolve, reject) => {
      if (completeRequestTimeoutMs > 0 && Number.isFinite(completeRequestTimeoutMs)) {
        timer = setTimeout(() => {
          controller.abort();
          void activeResponse?.body?.cancel().catch(() => {});
          reject(createAbortError(`Chat request timed out after ${completeRequestTimeoutMs}ms.`));
        }, completeRequestTimeoutMs);
      }
    });

    try {
      const work = (async () => {
        const response = await fetchImpl(options.endpoint, {
          body: JSON.stringify(buildChatRequestBody(messages, options.maxTokens)),
          headers: buildJsonHeaders(options.apiKey, 'SCS_ASSISTANT_CHAT_API_KEY'),
          method: 'POST',
          signal: controller.signal,
        });
        activeResponse = response;

        if (!response.ok) {
          void response.body?.cancel().catch(() => {});
          throw new Error(`Chat request failed with ${response.status}.`);
        }

        const data = (await response.json()) as ChatCompletionResponse;
        return data.choices?.[0]?.message?.content ?? '';
      })();
      work.catch(() => {});

      return await Promise.race([work, timeoutGuard]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  async function completeStream(
    messages: ModelMessage[],
    onDelta: (delta: string) => void,
    callOptions: ChatStreamCallOptions = {},
  ) {
    const externalSignal = callOptions.signal;

    if (externalSignal?.aborted) {
      throw createAbortError('Chat stream aborted.');
    }

    const idleTimeoutMs = callOptions.streamIdleTimeoutMs ?? defaultIdleTimeout;
    const streamController = new AbortController();
    const onExternalAbort = () => {
      streamController.abort();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    const requestTimer = setTimeout(() => {
      streamController.abort();
    }, streamRequestTimeoutMs);

    let response: Response;

    try {
      response = await fetchImpl(options.endpoint, {
        body: JSON.stringify(
          buildChatRequestBody(messages, callOptions.maxTokens ?? options.maxTokens, true),
        ),
        headers: {
          ...buildJsonHeaders(options.apiKey, 'SCS_ASSISTANT_CHAT_API_KEY'),
          accept: 'text/event-stream',
        },
        method: 'POST',
        signal: streamController.signal,
      });
    } finally {
      clearTimeout(requestTimer);
    }

    try {
      if (!response.ok) {
        throw new Error(`Chat stream request failed with ${response.status}.`);
      }

      const contentType = response.headers.get('content-type') ?? '';

      if (!contentType.includes('text/event-stream')) {
        const data = (await response.json()) as ChatCompletionResponse;
        onDelta(data.choices?.[0]?.message?.content ?? '');
        return;
      }

      const reader = response.body?.getReader();

      if (!reader) {
        throw new Error('Chat stream response did not include a body.');
      }

      await readEventStream(
        reader,
        (frame) => {
          const delta = readChatStreamDelta(frame);

          if (delta === '[DONE]') {
            return false;
          }

          if (delta) {
            onDelta(delta);
          }

          return true;
        },
        {
          controller: streamController,
          externalSignal,
          idleTimeoutMs,
        },
      );
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  return {
    complete,
    completeStream,
  };
}

export function createEmbeddingClient(options: EmbeddingClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const batchSize = Math.max(1, options.batchSize);
  const maxRetries = Math.max(0, options.maxRetries ?? 0);
  const timeoutMs = options.timeoutMs ?? 30_000;

  async function embed(input: string) {
    const [embedding] = await embedBatch([input]);

    if (!embedding) {
      throw new Error('Embedding response did not include a vector.');
    }

    return embedding;
  }

  async function embedBatch(inputs: string[]) {
    if (inputs.length === 0) {
      return [];
    }

    if (inputs.length > batchSize) {
      throw new Error(`Embedding batch cannot exceed ${batchSize} inputs.`);
    }

    const response = await requestEmbeddingWithRetry(
      fetchImpl,
      options.endpoint,
      {
        body: JSON.stringify({
          dimensions: options.dimensions,
          encoding_format: 'float',
          input: inputs,
          model: options.model,
        }),
        headers: buildJsonHeaders(options.apiKey, 'SCS_ASSISTANT_EMBEDDING_API_KEY'),
        method: 'POST',
      },
      {
        maxRetries,
        timeoutMs,
      },
    );

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Embedding request failed: ${response.status} ${body}`);
    }

    const data = (await response.json()) as EmbeddingResponse;
    const embeddings =
      data.data
        ?.slice()
        .sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
        .map((item) => item.embedding) ?? (data.embedding ? [data.embedding] : []);

    if (embeddings.length !== inputs.length || embeddings.some((embedding) => !embedding?.length)) {
      throw new Error('Embedding response did not include all requested vectors.');
    }

    return embeddings.map((embedding) => {
      if (!embedding) {
        throw new Error('Embedding response did not include a vector.');
      }

      if (embedding.length !== options.dimensions) {
        throw new Error(
          `Embedding response dimension mismatch: expected ${options.dimensions}, got ${embedding.length}.`,
        );
      }

      return embedding;
    });
  }

  return {
    embed,
    embedBatch,
  };
}

export function readChatStreamDelta(frame: string) {
  const data = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n')
    .trim();

  if (!data) {
    return '';
  }

  if (data === '[DONE]') {
    return '[DONE]';
  }

  try {
    const parsed = JSON.parse(data) as ChatCompletionResponse;
    return parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? '';
  } catch {
    return '';
  }
}

export async function readEventStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onFrame: (frame: string) => boolean,
  options: ReadEventStreamOptions = {},
) {
  const decoder = new TextDecoder();
  const idleTimeoutMs = options.idleTimeoutMs ?? defaultStreamIdleTimeoutMs;
  let buffer = '';

  while (true) {
    const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs, options);

    if (done) {
      const trailing = buffer.trim();
      if (trailing) {
        onFrame(trailing);
      }
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let frameEnd = buffer.indexOf('\n\n');

    while (frameEnd !== -1) {
      const frame = buffer.slice(0, frameEnd);
      buffer = buffer.slice(frameEnd + 2);

      if (!onFrame(frame)) {
        void reader.cancel().catch(() => {});
        return;
      }

      frameEnd = buffer.indexOf('\n\n');
    }
  }
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  options: ReadEventStreamOptions,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  const { controller, externalSignal } = options;

  if (externalSignal?.aborted) {
    controller?.abort();
    void reader.cancel().catch(() => {});
    throw createAbortError('Chat stream aborted.');
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  let streamGuardError: Error | null = null;

  const guardPromise = new Promise<never>((_resolve, reject) => {
    if (idleTimeoutMs > 0 && Number.isFinite(idleTimeoutMs)) {
      timer = setTimeout(() => {
        const timeoutError = new Error(`Chat stream idle timeout after ${idleTimeoutMs}ms.`);
        timeoutError.name = 'TimeoutError';
        streamGuardError = timeoutError;
        reject(timeoutError);
        controller?.abort();
        void reader.cancel().catch(() => {});
      }, idleTimeoutMs);
    }

    if (externalSignal) {
      onAbort = () => {
        const abortError = createAbortError('Chat stream aborted.');
        streamGuardError = abortError;
        reject(abortError);
        controller?.abort();
        void reader.cancel().catch(() => {});
      };
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  });

  try {
    const result = await Promise.race([reader.read(), guardPromise]);
    if (streamGuardError) {
      throw streamGuardError;
    }
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (externalSignal && onAbort) {
      externalSignal.removeEventListener('abort', onAbort);
    }
  }
}

function createAbortError(message: string) {
  return new DOMException(message, 'AbortError');
}

async function requestWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function requestEmbeddingWithRetry(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  options: { maxRetries: number; timeoutMs: number },
) {
  for (let attempt = 0; attempt <= options.maxRetries; attempt += 1) {
    try {
      const response = await requestWithTimeout(fetchImpl, url, init, options.timeoutMs);

      if (response.ok || !isRetryableStatus(response.status) || attempt >= options.maxRetries) {
        return response;
      }
    } catch (error) {
      if (!isRetryableRequestError(error) || attempt >= options.maxRetries) {
        throw error;
      }
    }

    await wait(retryDelayMs(attempt));
  }

  throw new Error('Embedding request failed after retries.');
}

function isRetryableStatus(status: number) {
  return status === 429 || status >= 500;
}

function isRetryableRequestError(error: unknown) {
  if (!(error instanceof Error)) {
    return false;
  }

  return error.name === 'AbortError' || error.name === 'TimeoutError' || error.name === 'TypeError';
}

function retryDelayMs(attempt: number) {
  return Math.min(1_000 * 2 ** attempt, 8_000);
}

async function wait(ms: number) {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildJsonHeaders(apiKey: string, envName: string) {
  if (!apiKey) {
    throw new Error(`${envName} is required.`);
  }

  return {
    authorization: `Bearer ${apiKey}`,
    'content-type': 'application/json',
  };
}
