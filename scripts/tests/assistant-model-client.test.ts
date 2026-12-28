import { describe, expect, it } from 'vitest';
import { readOptionalBooleanEnv } from '../../assistant-api/src/assistant/runtime';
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
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('streams DeepSeek-compatible deltas', async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const encoder = new TextEncoder();
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ init, url });
      return new Response(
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
    };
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

    const streamBody = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;

    expect(content).toBe('你好');
    expect(streamBody).toMatchObject({
      max_tokens: 512,
      model: 'deepseek-v4-flash',
      stream: true,
      thinking: { type: 'disabled' },
    });
    expect(streamBody).not.toHaveProperty('reasoning_effort');
  });

  it('omits thinking and sends reasoning_effort for OpenAI-compatible Gemini chat requests', async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const encoder = new TextEncoder();
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ init, url });
      const parsed = JSON.parse(String(init.body)) as { stream?: boolean };
      if (parsed.stream) {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'data: {"choices":[{"delta":{"content":"流式"}}]}\n\ndata: [DONE]\n\n',
                ),
              );
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '非流式' } }] }), {
        headers: { 'content-type': 'application/json' },
      });
    };

    const client = createChatCompletionClient({
      apiKey: 'gemini-key',
      disableThinking: false,
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      fetchImpl,
      maxTokens: 768,
      model: 'gemini-3.5-flash-lite',
      reasoningEffort: 'minimal',
    });

    const answer = await client.complete([{ content: '你好', role: 'user' }]);
    let streamed = '';
    await client.completeStream([{ content: '你好', role: 'user' }], (delta) => {
      streamed += delta;
    });

    const nonStreamBody = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    const streamBody = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;

    expect(answer).toBe('非流式');
    expect(streamed).toBe('流式');
    expect(nonStreamBody).not.toHaveProperty('thinking');
    expect(nonStreamBody).not.toHaveProperty('stream');
    expect(nonStreamBody.reasoning_effort).toBe('minimal');
    expect(streamBody).not.toHaveProperty('thinking');
    expect(streamBody.reasoning_effort).toBe('minimal');
    expect(streamBody.stream).toBe(true);
  });

  it('omits thinking automatically when reasoningEffort is set or disableThinking is false', async () => {
    const calls: Array<{ init: RequestInit; url: string }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ init, url });
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        headers: { 'content-type': 'application/json' },
      });
    };

    const effortOnlyClient = createChatCompletionClient({
      apiKey: 'gemini-key',
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'gemini-3.5-flash-lite',
      reasoningEffort: ' minimal ',
    });
    const disableFalseClient = createChatCompletionClient({
      apiKey: 'gemini-key',
      disableThinking: false,
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'gemini-3.5-flash-lite',
    });
    const blankEffortClient = createChatCompletionClient({
      apiKey: 'chat-key',
      endpoint: 'https://api.deepseek.com/chat/completions',
      fetchImpl,
      maxTokens: 512,
      model: 'deepseek-v4-flash',
      reasoningEffort: '   ',
    });

    await effortOnlyClient.complete([{ content: 'hi', role: 'user' }]);
    await disableFalseClient.complete([{ content: 'hi', role: 'user' }]);
    await blankEffortClient.complete([{ content: 'hi', role: 'user' }]);

    const effortOnlyBody = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>;
    const disableFalseBody = JSON.parse(String(calls[1]?.init.body)) as Record<string, unknown>;
    const blankEffortBody = JSON.parse(String(calls[2]?.init.body)) as Record<string, unknown>;

    expect(effortOnlyBody).not.toHaveProperty('thinking');
    expect(effortOnlyBody.reasoning_effort).toBe('minimal');
    expect(disableFalseBody).not.toHaveProperty('thinking');
    expect(disableFalseBody).not.toHaveProperty('reasoning_effort');
    expect(blankEffortBody.thinking).toEqual({ type: 'disabled' });
    expect(blankEffortBody).not.toHaveProperty('reasoning_effort');
  });

  it('parses SCS_ASSISTANT_CHAT_DISABLE_THINKING boolean env values', () => {
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: 'true',
      }),
    ).toBe(true);
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: ' TRUE ',
      }),
    ).toBe(true);
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: '1',
      }),
    ).toBe(true);
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: 'false',
      }),
    ).toBe(false);
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: ' 0 ',
      }),
    ).toBe(false);
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: '  ',
      }),
    ).toBeUndefined();
    expect(
      readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {
        SCS_ASSISTANT_CHAT_DISABLE_THINKING: 'yes',
      }),
    ).toBeUndefined();
    expect(readOptionalBooleanEnv('SCS_ASSISTANT_CHAT_DISABLE_THINKING', {})).toBeUndefined();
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
