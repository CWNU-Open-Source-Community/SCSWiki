import { describe, expect, it } from 'vitest';
import {
  createChatCompletionClient,
  createEmbeddingClient,
  type FetchLike,
} from '../../assistant-api/src/model-client';

function makeVector(seed: number, dimensions = 1024) {
  return Array.from({ length: dimensions }, (_, index) => seed + index / dimensions);
}

describe('assistant model clients', () => {
  it('sends DeepSeek chat requests with auth and disabled thinking', async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ init, url });
      return new Response(JSON.stringify({ choices: [{ message: { content: '回答' } }] }), {
        headers: { 'content-type': 'application/json' },
      });
    };
    const client = createChatCompletionClient({
      apiKey: 'chat-key',
      endpoint: 'https://api.deepseek.com/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'deepseek-v4-flash',
    });

    const answer = await client.complete([{ content: '你好', role: 'user' }]);
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      max_tokens: number;
      model: string;
      thinking: { type: string };
    };
    const headers = calls[0]?.init.headers as Record<string, string>;

    expect(answer).toBe('回答');
    expect(calls[0]?.url).toBe('https://api.deepseek.com/chat/completions');
    expect(headers.authorization).toBe('Bearer chat-key');
    expect(body).toMatchObject({
      max_tokens: 512,
      model: 'deepseek-v4-flash',
      thinking: { type: 'disabled' },
    });
  });

  it('streams DeepSeek-compatible deltas', async () => {
    const encoder = new TextEncoder();
    const fetchImpl: FetchLike = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                [
                  'data: {"choices":[{"delta":{"content":"你"}}]}',
                  '',
                  'data: {"choices":[{"delta":{"content":"好"}}]}',
                  '',
                  'data: [DONE]',
                  '',
                ].join('\n'),
              ),
            );
            controller.close();
          },
        }),
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    const client = createChatCompletionClient({
      apiKey: 'chat-key',
      endpoint: 'https://api.deepseek.com/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'deepseek-v4-flash',
    });
    let content = '';

    await client.completeStream([{ content: '你好', role: 'user' }], (delta) => {
      content += delta;
    });

    expect(content).toBe('你好');
  });

  it('aborts and rejects when a streaming response stalls past streamIdleTimeoutMs (P2-2)', async () => {
    const encoder = new TextEncoder();
    let upstreamSignal: AbortSignal | null | undefined;

    const fetchImpl: FetchLike = async (_url, init) => {
      upstreamSignal = init.signal;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"前半句"}}]}\n\n'),
            );
            // Intentionally never enqueue [DONE] or close to simulate a stalled stream.
          },
        }),
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    };

    const client = createChatCompletionClient({
      apiKey: 'chat-key',
      endpoint: 'https://api.deepseek.com/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'deepseek-v4-flash',
      streamIdleTimeoutMs: 25,
    });

    let emitted = '';
    await expect(
      client.completeStream([{ content: '测试超时', role: 'user' }], (delta) => {
        emitted += delta;
      }),
    ).rejects.toThrow(/idle timeout/i);

    expect(emitted).toBe('前半句');
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it('propagates caller AbortSignal immediately to cancel upstream streaming (P2-2)', async () => {
    const encoder = new TextEncoder();
    let upstreamSignal: AbortSignal | null | undefined;
    const callerController = new AbortController();

    const fetchImpl: FetchLike = async (_url, init) => {
      upstreamSignal = init.signal;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'),
            );
          },
        }),
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      );
    };

    const client = createChatCompletionClient({
      apiKey: 'chat-key',
      endpoint: 'https://api.deepseek.com/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'deepseek-v4-flash',
      streamIdleTimeoutMs: 5_000,
    });

    let emitted = '';
    const streamPromise = client.completeStream(
      [{ content: '测试主动停止', role: 'user' }],
      (delta) => {
        emitted += delta;
        callerController.abort();
      },
      { signal: callerController.signal },
    );

    await expect(streamPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(emitted).toBe('第一段');
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it('sends DashScope embedding requests with text-embedding-v4 dimensions', async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ init, url });
      return new Response(
        JSON.stringify({
          data: [
            { embedding: makeVector(1), index: 0 },
            { embedding: makeVector(2), index: 1 },
          ],
        }),
        {
          headers: { 'content-type': 'application/json' },
        },
      );
    };
    const client = createEmbeddingClient({
      apiKey: 'embedding-key',
      batchSize: 10,
      dimensions: 1024,
      endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
      fetchImpl,
      model: 'text-embedding-v4',
    });

    const embeddings = await client.embedBatch(['问题一', '问题二']);
    const body = JSON.parse(String(calls[0]?.init.body)) as {
      dimensions: number;
      encoding_format: string;
      input: string[];
      model: string;
    };
    const headers = calls[0]?.init.headers as Record<string, string>;

    expect(embeddings).toHaveLength(2);
    expect(embeddings[0]).toHaveLength(1024);
    expect(calls[0]?.url).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings');
    expect(headers.authorization).toBe('Bearer embedding-key');
    expect(body).toMatchObject({
      dimensions: 1024,
      encoding_format: 'float',
      input: ['问题一', '问题二'],
      model: 'text-embedding-v4',
    });
  });

  it('retries embedding requests after abort errors', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;

      if (calls === 1) {
        throw new DOMException('request timed out', 'AbortError');
      }

      return new Response(
        JSON.stringify({
          data: [{ embedding: makeVector(1), index: 0 }],
        }),
        {
          headers: { 'content-type': 'application/json' },
        },
      );
    };
    const client = createEmbeddingClient({
      apiKey: 'embedding-key',
      batchSize: 10,
      dimensions: 1024,
      endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
      fetchImpl,
      maxRetries: 1,
      model: 'text-embedding-v4',
      timeoutMs: 1,
    });

    const embeddings = await client.embedBatch(['测试']);

    expect(calls).toBe(2);
    expect(embeddings[0]).toHaveLength(1024);
  });
});
