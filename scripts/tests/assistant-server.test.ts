import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createAssistantRuntime } from '../../assistant-api/src/assistant/runtime';
import type { AssistantIndexFile } from '../../assistant-api/src/index-file';
import {
  createAssistantApiServer,
  type AssistantApiServerOptions,
} from '../../assistant-api/src/server';
import { writeAssistantIndexAtomically } from '../build-assistant-index';

function makeIndexFile(overrides: Partial<AssistantIndexFile> = {}): AssistantIndexFile {
  return {
    chunkCount: 2,
    chunks: [
      {
        category: 'services',
        content_type: 'official-source',
        description: '计算机学院本科生转专业实施方案',
        embedding: [1, 0],
        file: 'docs/services/transfer-major.md',
        headingPath: ['本科生转专业', '拟接收名额参考'],
        id: 'chunk-transfer',
        sources: [
          {
            name: '计算机学院2025级全日制本科学生转专业工作实施方案',
            url: 'https://jsj.cwnu.edu.cn/info/1064/19936.htm',
          },
        ],
        status: 'active',
        text: '本科生转专业 / 拟接收名额参考\n软件工程 25 人，计算机科学与技术 15 人，网络空间安全 20 人。详见 [资料](/materials/computer-os/exam-review-notes.pdf)。',
        title: '本科生转专业',
        url: '/services/transfer-major',
      },
      {
        category: 'competitions',
        content_type: 'official-source',
        description: '蓝桥杯赛事说明',
        embedding: [0, 1],
        file: 'docs/events/lanqiao.md',
        headingPath: ['蓝桥杯全国大学生软件和信息技术大赛'],
        id: 'chunk-lanqiao',
        sources: [],
        status: 'needs-review',
        text: '蓝桥杯全国大学生软件和信息技术大赛\n页面链接：/events/lanqiao\n页面状态：待核验',
        title: '蓝桥杯全国大学生软件和信息技术大赛',
        url: '/events/lanqiao',
      },
    ],
    createdAt: '2026-12-26T00:00:00.000Z',
    embeddingDimensions: 2,
    embeddingModel: 'text-embedding-v4',
    gitCommit: '93042edabc123',
    version: 1,
    ...overrides,
  };
}

const activeServers: http.Server[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
});

async function startTestServer(options: AssistantApiServerOptions) {
  const handle = await createAssistantApiServer({
    embeddingDimensions: 2,
    embeddingModel: 'text-embedding-v4',
    ...options,
  });

  await new Promise<void>((resolve) => {
    handle.server.listen(0, '127.0.0.1', () => resolve());
  });
  activeServers.push(handle.server);

  const address = handle.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    ...handle,
    baseUrl,
  };
}

describe('assistant HTTP server (P1-6, P2-1 ~ P2-6)', () => {
  it('exposes gitCommit and chunk count in /health and retains working index on corrupt or mismatched hot reload (P2-3)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-server-'));
    const indexPath = path.join(tmpDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(makeIndexFile()), 'utf8');

    const { baseUrl } = await startTestServer({
      complete: async () =>
        '转专业到软件工程拟接收 25 人，见 [本科生转专业](/services/transfer-major)。',
      embed: async () => [1, 0],
      indexPath,
    });

    const health1 = await fetch(`${baseUrl}/health`).then((r) => r.json());
    expect(health1.index).toMatchObject({
      chunks: 2,
      error: null,
      gitCommit: '93042edabc123',
      lastReloadError: null,
      loaded: true,
    });

    // 1. Overwrite index file with truncated/corrupt JSON during runtime.
    fs.writeFileSync(indexPath, '{"version": 1, "chunks": [broken', 'utf8');

    const chatDuringCorrupt = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    expect(chatDuringCorrupt.status).toBe(200);
    const chatData = await chatDuringCorrupt.json();
    expect(chatData.answer).toContain('25 人');

    const healthAfterCorrupt = await fetch(`${baseUrl}/health`).then((r) => r.json());
    expect(healthAfterCorrupt.index.loaded).toBe(true);
    expect(healthAfterCorrupt.index.chunks).toBe(2);
    expect(healthAfterCorrupt.index.error).toBeNull();
    expect(healthAfterCorrupt.index.lastReloadError?.code).toBe('index_reload_failed');

    // 2. Overwrite with mismatched embedding dimensions — still retains old index!
    fs.writeFileSync(
      indexPath,
      JSON.stringify(makeIndexFile({ embeddingDimensions: 1024 })),
      'utf8',
    );
    const chatDuringMismatch = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    expect(chatDuringMismatch.status).toBe(200);

    const healthAfterMismatch = await fetch(`${baseUrl}/health`).then((r) => r.json());
    expect(healthAfterMismatch.index.loaded).toBe(true);
    expect(healthAfterMismatch.index.lastReloadError?.code).toBe(
      'index_embedding_dimensions_mismatch',
    );

    // 3. Atomic write of a valid updated index clears lastReloadError and updates gitCommit.
    await writeAssistantIndexAtomically(indexPath, {
      ...makeIndexFile(),
      gitCommit: 'abcdef123456',
    });

    const chatAfterRecovery = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    expect(chatAfterRecovery.status).toBe(200);

    const healthRecovered = await fetch(`${baseUrl}/health`).then((r) => r.json());
    expect(healthRecovered.index).toMatchObject({
      chunks: 2,
      error: null,
      gitCommit: 'abcdef123456',
      lastReloadError: null,
      loaded: true,
    });
  });

  it('aborts upstream LLM stream immediately when SSE client disconnects (P2-2)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-abort-'));
    const indexPath = path.join(tmpDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(makeIndexFile()), 'utf8');

    let upstreamAborted = false;
    let notifyAborted!: () => void;
    const abortedPromise = new Promise<void>((resolve) => {
      notifyAborted = resolve;
    });

    const { baseUrl } = await startTestServer({
      completeStream: async (_messages, onDelta, streamOptions) => {
        onDelta('第一段内容');
        await new Promise<void>((_resolve, reject) => {
          streamOptions?.signal?.addEventListener(
            'abort',
            () => {
              upstreamAborted = true;
              notifyAborted();
              reject(new DOMException('client disconnected', 'AbortError'));
            },
            { once: true },
          );
        });
      },
      embed: async () => [1, 0],
      indexPath,
    });

    const clientAbort = new AbortController();
    const response = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程', stream: true }),
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
      },
      method: 'POST',
      signal: clientAbort.signal,
    });

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seenDelta = false;

    while (!seenDelta) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkText = decoder.decode(value, { stream: true });
      if (chunkText.includes('第一段内容')) {
        seenDelta = true;
        clientAbort.abort();
      }
    }

    await abortedPromise;
    expect(upstreamAborted).toBe(true);
  });

  it('sanitizes streamed links/images and degrades gracefully on embedding or pre-token LLM stream outage (P1-6, P2-1, P2-5)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-stream-'));
    const indexPath = path.join(tmpDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(makeIndexFile()), 'utf8');

    // 1. Streaming link allowlist + image stripping + embedding outage degradation
    const serverA = await startTestServer({
      completeStream: async (_messages, onDelta) => {
        onDelta('![二维码](https://evil.example.com/qr.png)');
        onDelta('请参考 [转专业方案](/services/transfer-major) 与 ');
        onDelta('[虚构页](/course/not-exist) 及 [外部钓鱼](https://phishing.example.com/login)。');
      },
      embed: async () => {
        throw new Error('DashScope 503');
      },
      indexPath,
    });

    const sseTextA = await fetch(`${serverA.baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程', stream: true }),
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => r.text());

    expect(sseTextA).toContain('向量检索暂时不可用，当前基于关键词检索回答');
    expect(sseTextA).toContain('[转专业方案](/services/transfer-major)');
    expect(sseTextA).not.toContain('https://evil.example.com/qr.png');
    expect(sseTextA).not.toContain('/course/not-exist');
    expect(sseTextA).not.toContain('https://phishing.example.com/login');
    expect(sseTextA).toContain('虚构页');
    expect(sseTextA).toContain('外部钓鱼');
    expect(sseTextA).toContain('event: done');

    // 2. Pre-token LLM stream failure degrades to extractive fallback with event: done
    const serverB = await startTestServer({
      completeStream: async () => {
        throw new Error('DeepSeek 502');
      },
      embed: async () => [1, 0],
      indexPath,
    });

    const sseTextB = await fetch(`${serverB.baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程', stream: true }),
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => r.text());

    expect(sseTextB).toContain('生成模型服务暂时不可用，以下为 SCSWiki 相关原文摘录：');
    expect(sseTextB).toContain('软件工程 25 人');
    expect(sseTextB).toContain('event: done');

    // 3. Mid-stream LLM failure after partial output preserves already-streamed delta and emits Chinese error event
    const serverC = await startTestServer({
      completeStream: async (_messages, onDelta) => {
        onDelta('已经生成的前半截回答。');
        throw new Error('stream dropped');
      },
      embed: async () => [1, 0],
      indexPath,
    });

    const sseTextC = await fetch(`${serverC.baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程', stream: true }),
      headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
      method: 'POST',
    }).then((r) => r.text());

    expect(sseTextC).toContain('已经生成的前半截回答。');
    expect(sseTextC).toContain('event: error');
    expect(sseTextC).toContain('生成模型响应中断');
  });

  it('prunes expired IP rate-limit buckets, enforces ASSISTANT_DAILY_CAP, and returns Chinese errors (P2-1, P2-6)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-limits-'));
    const indexPath = path.join(tmpDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(makeIndexFile()), 'utf8');

    let currentTime = Date.parse('2026-12-26T04:00:00.000Z'); // 12:00 Asia/Shanghai
    const { baseUrl, getDailyUsageCount, getRateLimitStoreSize } = await startTestServer({
      complete: async () => '回答 [本科生转专业](/services/transfer-major)。',
      dailyCap: 3,
      embed: async () => [1, 0],
      indexPath,
      now: () => currentTime,
      rateLimitMax: 2,
      rateLimitWindowMs: 60_000,
    });

    // Disallowed origin returns Chinese 403
    const forbidden = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '测试' }),
      headers: { 'content-type': 'application/json', origin: 'https://malicious.example.com' },
      method: 'POST',
    });
    expect(forbidden.status).toBe(403);
    const forbiddenBody = await forbidden.json();
    expect(forbiddenBody.error.message).toContain('当前来源未被允许');

    // Two requests from IP-A succeed; third within window gets Chinese 429 rate_limited (does not burn daily cap!)
    for (let i = 0; i < 2; i += 1) {
      const okRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        body: JSON.stringify({ message: '怎么转到软件工程' }),
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
        method: 'POST',
      });
      expect(okRes.status).toBe(200);
    }
    expect(getRateLimitStoreSize()).toBe(1);
    expect(getDailyUsageCount()).toBe(2);

    const ipLimited = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' },
      method: 'POST',
    });
    expect(ipLimited.status).toBe(429);
    const ipLimitedBody = await ipLimited.json();
    expect(ipLimitedBody.error.code).toBe('rate_limited');
    expect(ipLimitedBody.error.message).toContain('请求过于频繁');
    expect(getDailyUsageCount()).toBe(2);

    // Advance time past rateLimitWindowMs (still same day): IP-A expired bucket is pruned when IP-B calls!
    currentTime += 61_000;
    const thirdDailyCall = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.2' },
      method: 'POST',
    });
    expect(thirdDailyCall.status).toBe(200);
    // Expired 10.0.0.1 bucket was pruned; only 10.0.0.2 remains!
    expect(getRateLimitStoreSize()).toBe(1);
    expect(getDailyUsageCount()).toBe(3);

    // Fourth call on the same day hits dailyCap=3 and returns Chinese 429 daily_cap_exceeded
    const capLimited = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
      method: 'POST',
    });
    expect(capLimited.status).toBe(429);
    const capLimitedBody = await capLimited.json();
    expect(capLimitedBody.error.code).toBe('daily_cap_exceeded');
    expect(capLimitedBody.error.message).toContain('今日智能助手问答次数已达上限');

    // Advance 24 hours to next day: daily cap resets automatically!
    currentTime += 24 * 60 * 60 * 1000;
    const nextDayCall = await fetch(`${baseUrl}/api/assistant/chat`, {
      body: JSON.stringify({ message: '怎么转到软件工程' }),
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.3' },
      method: 'POST',
    });
    expect(nextDayCall.status).toBe(200);
    expect(getDailyUsageCount()).toBe(1);
  });

  it('wires SCS_ASSISTANT_CHAT_DISABLE_THINKING and SCS_ASSISTANT_CHAT_REASONING_EFFORT into chat and bot clients', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scswiki-assistant-chat-env-'));
    const indexPath = path.join(tmpDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(makeIndexFile()), 'utf8');

    const upstreamBodies: Array<Record<string, unknown>> = [];
    const upstreamServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      upstreamBodies.push(parsed);

      if (parsed.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end('data: {"choices":[{"delta":{"content":"软件工程 25 人。"}}]}\n\ndata: [DONE]\n\n');
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [
            { message: { content: '软件工程 25 人 [本科生转专业](/services/transfer-major)。' } },
          ],
        }),
      );
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, '127.0.0.1', () => resolve());
    });
    activeServers.push(upstreamServer);
    const upstreamAddress = upstreamServer.address() as AddressInfo;
    const chatEndpoint = `http://127.0.0.1:${upstreamAddress.port}/v1beta/openai/chat/completions`;

    const prevDisableThinking = process.env.SCS_ASSISTANT_CHAT_DISABLE_THINKING;
    const prevReasoningEffort = process.env.SCS_ASSISTANT_CHAT_REASONING_EFFORT;

    try {
      process.env.SCS_ASSISTANT_CHAT_DISABLE_THINKING = 'false';
      process.env.SCS_ASSISTANT_CHAT_REASONING_EFFORT = ' minimal ';

      const runtime = await createAssistantRuntime({
        chatApiKey: 'test-gemini-key',
        chatEndpoint,
        chatModel: 'gemini-3.5-flash-lite',
        embed: async () => [1, 0],
        embeddingDimensions: 2,
        embeddingModel: 'text-embedding-v4',
        indexPath,
      });

      const apiServer = http.createServer(runtime.handleRequest);
      await new Promise<void>((resolve) => {
        apiServer.listen(0, '127.0.0.1', () => resolve());
      });
      activeServers.push(apiServer);
      const apiAddress = apiServer.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

      const nonStreamRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        body: JSON.stringify({ message: '怎么转到软件工程' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      expect(nonStreamRes.status).toBe(200);

      const streamRes = await fetch(`${baseUrl}/api/assistant/chat`, {
        body: JSON.stringify({ message: '怎么转到软件工程', stream: true }),
        headers: { accept: 'text/event-stream', 'content-type': 'application/json' },
        method: 'POST',
      });
      expect(streamRes.status).toBe(200);
      await streamRes.text();

      const botAnswer = await runtime.botComplete(
        [{ content: '怎么转到软件工程', role: 'user' }],
        new AbortController().signal,
        () => {},
      );
      expect(botAnswer).toContain('25 人');

      expect(upstreamBodies).toHaveLength(3);
      for (const body of upstreamBodies) {
        expect(body).not.toHaveProperty('thinking');
        expect(body.reasoning_effort).toBe('minimal');
        expect(body.model).toBe('gemini-3.5-flash-lite');
      }
      expect(upstreamBodies[0]).not.toHaveProperty('stream');
      expect(upstreamBodies[1]?.stream).toBe(true);
      expect(upstreamBodies[2]?.stream).toBe(true);
    } finally {
      if (prevDisableThinking === undefined) {
        delete process.env.SCS_ASSISTANT_CHAT_DISABLE_THINKING;
      } else {
        process.env.SCS_ASSISTANT_CHAT_DISABLE_THINKING = prevDisableThinking;
      }
      if (prevReasoningEffort === undefined) {
        delete process.env.SCS_ASSISTANT_CHAT_REASONING_EFFORT;
      } else {
        process.env.SCS_ASSISTANT_CHAT_REASONING_EFFORT = prevReasoningEffort;
      }
      fs.rmSync(tmpDir, { force: true, recursive: true });
    }
  });
});
