import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ROUTES } from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validPayloads } from '../../shared/test/payloads';
import { Api } from '../src/core/api';
import { instructions, tools } from '../src/mcp/schemas';
import { callTool } from '../src/mcp/tools';
import { buildBin } from './bin';
import {
  deferred,
  generatePat,
  samplePdf,
  sampleZip,
  startFakeApi,
  type FakeApi,
} from './fake-api';

const timerControl = vi.hoisted(() => ({ scale: 1 }));

vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  return {
    ...actual,
    setTimeout: (
      delay?: number,
      value?: unknown,
      options?: Parameters<typeof actual.setTimeout>[2],
    ) =>
      actual.setTimeout(
        typeof delay === 'number' ? Math.max(1, Math.round(delay * timerControl.scale)) : delay,
        value,
        options,
      ),
  };
});

const MODERN_VERSION = '2026-07-28';
const PROTOCOL_KEY = 'io.modelcontextprotocol/protocolVersion';
const CAPABILITIES_KEY = 'io.modelcontextprotocol/clientCapabilities';

type McpSessionOptions = {
  token?: string;
  allowDirs?: string[];
  preload?: string;
  cwd?: string;
};

describe('scswiki MCP 双协议期、帧边界、stdout 纯净度与 9 工具全量测试', () => {
  let rootDir: string;
  let binPath: string;
  let fake: FakeApi;
  let workDir: string;
  let configDir: string;
  const activeChildren = new Set<ChildProcessWithoutNullStreams>();

  beforeAll(async () => {
    binPath = await buildBin();
    rootDir = await mkdtemp(join(tmpdir(), 'scswiki-mcp-suite-'));
  });

  beforeEach(async () => {
    timerControl.scale = 1;
    fake = await startFakeApi();
    workDir = await mkdtemp(join(rootDir, 'work-'));
    configDir = join(workDir, 'config');
  });

  afterEach(async () => {
    timerControl.scale = 1;
    await Promise.all(
      Array.from(activeChildren, async (child) => {
        if (child.exitCode === null && child.signalCode === null) {
          const closed = once(child, 'close');
          child.kill('SIGKILL');
          await closed;
        }
        activeChildren.delete(child);
      }),
    );
    expect(fake.faults).toEqual([]);
    await fake.close();
  });

  afterAll(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  function startMcp(opts: McpSessionOptions = {}) {
    const allowDirs = opts.allowDirs ?? [workDir];
    const cliArgs = ['mcp', ...allowDirs.flatMap((dir) => ['--allow-dir', dir])];
    const nodeArgs = opts.preload
      ? ['--import', opts.preload, binPath, ...cliArgs]
      : [binPath, ...cliArgs];
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: opts.cwd ?? workDir,
      SCSWIKI_CONFIG_DIR: configDir,
      SCSWIKI_API_URL: fake.apiUrl,
    };
    if (opts.token !== undefined) env.SCSWIKI_TOKEN = opts.token;
    const child = spawn(process.execPath, nodeArgs, {
      cwd: opts.cwd ?? workDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    activeChildren.add(child);
    child.once('close', () => activeChildren.delete(child));

    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (part: string) => {
      stderr += part;
    });
    const rawStdoutLines: string[] = [];
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const iterator = rl[Symbol.asyncIterator]();

    async function nextFrame(timeoutMs = 8000): Promise<unknown> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const step = await Promise.race([
          iterator.next(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`等待 MCP 响应超时，stderr=${stderr}`)),
              timeoutMs,
            );
          }),
        ]);
        if (step.done) {
          throw new Error(`MCP stdout 提前关闭，stderr=${stderr}`);
        }
        rawStdoutLines.push(step.value);
        return JSON.parse(step.value);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function sendRaw(data: string | Buffer) {
      child.stdin.write(data);
    }

    function sendJson(msg: unknown, lineEnding = '\n') {
      child.stdin.write(JSON.stringify(msg) + lineEnding);
    }

    async function closeAndExpectZero(maxMs = 2000) {
      const t0 = Date.now();
      const closed = once(child, 'close') as Promise<[number | null, NodeJS.Signals | null]>;
      child.stdin.end();
      const [code] = await closed;
      const elapsed = Date.now() - t0;
      expect(code, `stderr=${stderr}`).toBe(0);
      expect(elapsed).toBeLessThan(maxMs);
      rl.close();
    }

    return {
      child,
      getStderr: () => stderr,
      rawStdoutLines,
      nextFrame,
      sendRaw,
      sendJson,
      closeAndExpectZero,
    };
  }

  function modernMeta(version = MODERN_VERSION, clientCapabilities: unknown = {}) {
    return {
      [PROTOCOL_KEY]: version,
      ...(clientCapabilities !== undefined ? { [CAPABILITIES_KEY]: clientCapabilities } : {}),
    };
  }

  describe('双协议期握手、无状态现代模式与批量请求规则', () => {
    it('经典协议支持未初始化前 ping 与 -32602 提示、4 个已知版本回显、未知版本回退 2025-11-25 及 server/discover -32601', async () => {
      // Pre-initialize checks + known/unknown versions
      for (const [requested, expected] of [
        ['2025-11-25', '2025-11-25'],
        ['2025-06-18', '2025-06-18'],
        ['2025-03-26', '2025-03-26'],
        ['2024-11-05', '2024-11-05'],
        ['2099-01-01', '2025-11-25'],
      ] as const) {
        const mcp = startMcp();
        // Pre-init ping -> {}
        mcp.sendJson({ jsonrpc: '2.0', id: 'pre-ping', method: 'ping' });
        expect(await mcp.nextFrame()).toEqual({ jsonrpc: '2.0', id: 'pre-ping', result: {} });

        // Pre-init tools/list -> -32602 naming initialize & 2026-07-28
        mcp.sendJson({ jsonrpc: '2.0', id: 'pre-list', method: 'tools/list' });
        const preErr = (await mcp.nextFrame()) as { error: { code: number; message: string } };
        expect(preErr.error.code).toBe(-32602);
        expect(preErr.error.message).toContain('initialize');
        expect(preErr.error.message).toContain('2026-07-28');

        // initialize
        mcp.sendJson({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: requested,
            capabilities: {},
            clientInfo: { name: 'test', version: '1.0.0' },
          },
        });
        expect(await mcp.nextFrame()).toEqual({
          jsonrpc: '2.0',
          id: 1,
          result: {
            protocolVersion: expected,
            capabilities: { tools: {} },
            serverInfo: { name: 'scswiki', version: '0.1.0' },
            instructions,
          },
        });

        // Unknown notification is silently ignored
        mcp.sendJson({ jsonrpc: '2.0', method: 'notifications/initialized' });
        mcp.sendJson({ jsonrpc: '2.0', method: 'notifications/custom_ignored', params: { a: 1 } });

        // Classic server/discover -> -32601
        mcp.sendJson({ jsonrpc: '2.0', id: 2, method: 'server/discover', params: {} });
        expect(await mcp.nextFrame()).toMatchObject({
          jsonrpc: '2.0',
          id: 2,
          error: { code: -32601 },
        });

        // Classic ping after initialize -> {}
        mcp.sendJson({ jsonrpc: '2.0', id: 3, method: 'ping' });
        expect(await mcp.nextFrame()).toEqual({ jsonrpc: '2.0', id: 3, result: {} });

        await mcp.closeAndExpectZero();
      }
    });

    it('现代无状态协议 2026-07-28 支持 server/discover、未知版本 -32022、缺 clientCapabilities -32602 与现代 ping -32601', async () => {
      const mcp = startMcp();

      // 1. server/discover without initialize
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: { _meta: modernMeta() },
      });
      expect(await mcp.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 1,
        result: {
          resultType: 'complete',
          supportedVersions: [MODERN_VERSION],
          capabilities: { tools: {} },
          instructions,
          ttlMs: 3_600_000,
          cacheScope: 'public',
          _meta: {
            'io.modelcontextprotocol/serverInfo': { name: 'scswiki', version: '0.1.0' },
          },
        },
      });

      // 2. Unknown modern version -> -32022 with supported & requested
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: { _meta: modernMeta('2026-01-01') },
      });
      expect(await mcp.nextFrame()).toEqual({
        jsonrpc: '2.0',
        id: 2,
        error: {
          code: -32022,
          message: expect.any(String),
          data: {
            supported: [MODERN_VERSION],
            requested: '2026-01-01',
          },
        },
      });

      // 3. Missing clientCapabilities -> -32602
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        params: { _meta: { [PROTOCOL_KEY]: MODERN_VERSION } },
      });
      expect(await mcp.nextFrame()).toMatchObject({
        jsonrpc: '2.0',
        id: 3,
        error: { code: -32602 },
      });

      // 4. Modern ping -> -32601
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 4,
        method: 'ping',
        params: { _meta: modernMeta() },
      });
      expect(await mcp.nextFrame()).toMatchObject({
        jsonrpc: '2.0',
        id: 4,
        error: { code: -32601 },
      });

      // 5. Modern tools/list
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/list',
        params: { _meta: modernMeta() },
      });
      const listResp = (await mcp.nextFrame()) as {
        result: {
          resultType: string;
          ttlMs: number;
          cacheScope: string;
          tools: Array<{ name: string }>;
        };
      };
      expect(listResp.result.resultType).toBe('complete');
      expect(listResp.result.ttlMs).toBe(3_600_000);
      expect(listResp.result.cacheScope).toBe('public');
      expect(listResp.result.tools.map((t) => t.name)).toEqual(tools.map((t) => t.name));

      await mcp.closeAndExpectZero();
    });

    it('仅 2025-03-26 协商后支持 JSON-RPC 批量数组（含纯通知不回包、空数组 -32600），其他版本发数组返回 -32600', async () => {
      // 1. Before initialize -> array rejected with -32600
      const mcp2511 = startMcp();
      mcp2511.sendJson([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
      const preBatch = (await mcp2511.nextFrame()) as Record<string, unknown>;
      expect(preBatch).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
      expect(Object.hasOwn(preBatch, 'id')).toBe(false);

      // Negotiate 2025-11-25 -> array still rejected with -32600
      mcp2511.sendJson({
        jsonrpc: '2.0',
        id: 'init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'c', version: '1' },
        },
      });
      await mcp2511.nextFrame();
      mcp2511.sendJson([{ jsonrpc: '2.0', id: 2, method: 'ping' }]);
      const after2511 = (await mcp2511.nextFrame()) as Record<string, unknown>;
      expect(after2511).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
      expect(Object.hasOwn(after2511, 'id')).toBe(false);
      // Modern requestInside batch array -> still rejected with -32600
      mcp2511.sendJson([
        { jsonrpc: '2.0', id: 3, method: 'server/discover', params: { _meta: modernMeta() } },
      ]);
      const modernBatch = (await mcp2511.nextFrame()) as Record<string, unknown>;
      expect(modernBatch).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
      expect(Object.hasOwn(modernBatch, 'id')).toBe(false);
      await mcp2511.closeAndExpectZero();

      // 2. Negotiate 2025-03-26 -> batch supported!
      const mcp0326 = startMcp();
      mcp0326.sendJson({
        jsonrpc: '2.0',
        id: 'init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'c', version: '1' },
        },
      });
      const initRes = (await mcp0326.nextFrame()) as { result: { protocolVersion: string } };
      expect(initRes.result.protocolVersion).toBe('2025-03-26');

      // Empty array -> -32600 without id
      mcp0326.sendJson([]);
      const emptyRes = (await mcp0326.nextFrame()) as Record<string, unknown>;
      expect(emptyRes).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
      expect(Object.hasOwn(emptyRes, 'id')).toBe(false);

      // Pure notification array -> no response emitted
      mcp0326.sendJson([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 50 } },
      ]);

      // Mixed batch of requests + notification -> array of responses only
      mcp0326.sendJson([
        { jsonrpc: '2.0', id: 'b1', method: 'ping' },
        { jsonrpc: '2.0', method: 'notifications/custom' },
        { jsonrpc: '2.0', id: 'b2', method: 'tools/list' },
      ]);
      const batchReply = (await mcp0326.nextFrame()) as Array<{ id: string; result: unknown }>;
      expect(Array.isArray(batchReply)).toBe(true);
      expect(batchReply).toHaveLength(2);
      expect(batchReply.map((item) => item.id)).toEqual(['b1', 'b2']);

      await mcp0326.closeAndExpectZero();
    });
  });

  describe('帧边界、错误 id 省略规则与 stdout 纯净度', () => {
    it('支持 \\r\\n 分帧、跨块 UTF-8 字符、超 4 MiB 单行丢弃返回 -32600，非法 JSON -32700 与 id:null 请求 -32600 均不含 id 字段', async () => {
      const mcp = startMcp();

      // 1. \r\n framing
      mcp.sendJson(
        {
          jsonrpc: '2.0',
          id: 'crlf-1',
          method: 'server/discover',
          params: { _meta: modernMeta() },
        },
        '\r\n',
      );
      expect(await mcp.nextFrame()).toMatchObject({ jsonrpc: '2.0', id: 'crlf-1' });

      // 2. Multi-byte UTF-8 character split across two stdin chunks
      const splitPayload = Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 'utf8-split',
          method: 'tools/call',
          params: {
            _meta: modernMeta(),
            name: 'scswiki_search',
            arguments: { query: '操作系统' },
          },
        }) + '\r\n',
        'utf8',
      );
      const chineseByteOffset = splitPayload.indexOf(Buffer.from('操', 'utf8'));
      expect(chineseByteOffset).toBeGreaterThan(0);
      mcp.sendRaw(splitPayload.subarray(0, chineseByteOffset + 1));
      mcp.sendRaw(splitPayload.subarray(chineseByteOffset + 1));
      const splitResp = (await mcp.nextFrame()) as { id: string; result: { isError: boolean } };
      expect(splitResp.id).toBe('utf8-split');
      expect(splitResp.result.isError).toBe(false);

      // 3. Invalid JSON -> -32700, MUST NOT contain `id` (never `id: null`)
      mcp.sendRaw('{broken json\n');
      const parseErr = (await mcp.nextFrame()) as Record<string, unknown>;
      expect(parseErr).toEqual({
        jsonrpc: '2.0',
        error: { code: -32700, message: expect.any(String) },
      });
      expect('id' in parseErr).toBe(false);

      // 4. Request with `id: null` -> -32600, MUST NOT contain `id`
      mcp.sendRaw('{"jsonrpc":"2.0","id":null,"method":"ping"}\n');
      const nullIdErr = (await mcp.nextFrame()) as Record<string, unknown>;
      expect(nullIdErr).toEqual({
        jsonrpc: '2.0',
        error: { code: -32600, message: expect.any(String) },
      });
      expect('id' in nullIdErr).toBe(false);

      // 5. Oversized line > 4 MiB (both \n and \r\n) -> discarded, returns -32600 without id, session stays healthy
      const over4MiB = Buffer.alloc(4 * 1024 * 1024 + 128, 0x61);
      mcp.sendRaw(over4MiB);
      mcp.sendRaw('\r\n');
      const bigErr = (await mcp.nextFrame()) as Record<string, unknown>;
      expect(bigErr).toMatchObject({ jsonrpc: '2.0', error: { code: -32600 } });
      expect('id' in bigErr).toBe(false);

      // Subsequent request works cleanly
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'after-big',
        method: 'server/discover',
        params: { _meta: modernMeta() },
      });
      expect(await mcp.nextFrame()).toMatchObject({ jsonrpc: '2.0', id: 'after-big' });

      // Unknown tool and non-object arguments -> -32602
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'bad-tool',
        method: 'tools/call',
        params: { _meta: modernMeta(), name: 'scswiki_nonexistent', arguments: {} },
      });
      expect(await mcp.nextFrame()).toMatchObject({
        jsonrpc: '2.0',
        id: 'bad-tool',
        error: { code: -32602 },
      });

      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'bad-args',
        method: 'tools/call',
        params: { _meta: modernMeta(), name: 'scswiki_whoami', arguments: 'not-an-object' },
      });
      expect(await mcp.nextFrame()).toMatchObject({
        jsonrpc: '2.0',
        id: 'bad-args',
        error: { code: -32602 },
      });

      await mcp.closeAndExpectZero();
    });

    it('业务或依赖调用 console.log/info/debug 与 process.stdout.write 时全部脱敏重定向至 stderr，stdout 保持 100% 纯净 JSON-RPC', async () => {
      const secretPat = generatePat();
      const signedUploadUrl =
        'https://files.scswiki.com/scs-quarantine/att-1?X-Amz-Signature=supersecret999&X-Amz-Expires=900';
      const noisyPreload = join(workDir, 'noisy-dep.mjs');
      await writeFile(
        noisyPreload,
        [
          `const pat = ${JSON.stringify(secretPat)};`,
          `const url = ${JSON.stringify(signedUploadUrl)};`,
          'setTimeout(() => {',
          '  console.log("NOISY_LOG", pat, url);',
          '  console.info("NOISY_INFO", pat);',
          '  console.debug("NOISY_DEBUG", url);',
          '  process.stdout.write("NOISY_RAW_STDOUT " + pat + " " + url + "\\n");',
          '}, 20);',
        ].join('\n'),
      );

      // Also inject a secret token & signed URL inside a page body to verify tool output redaction
      fake.setPage('/faq/community', {
        body: `# 问答\n\n不要泄露令牌 ${secretPat} 或签名地址 ${signedUploadUrl}\n`,
      });

      const mcp = startMcp({ preload: noisyPreload });
      await new Promise((resolve) => setTimeout(resolve, 60));

      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'pure-1',
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'scswiki_get_page_source',
          arguments: { page: '/faq/community' },
        },
      });
      const resp = (await mcp.nextFrame()) as {
        id: string;
        result: {
          structuredContent: { body: string };
          content: Array<{ type: string; text: string }>;
        };
      };
      expect(resp.id).toBe('pure-1');
      expect(resp.result.structuredContent.body).toContain('scs_pat_***');
      expect(resp.result.structuredContent.body).not.toContain(secretPat);
      expect(resp.result.structuredContent.body).not.toContain('supersecret999');
      expect(JSON.parse(resp.result.content[0].text)).toEqual(resp.result.structuredContent);

      await mcp.closeAndExpectZero();

      // Every single line emitted on stdout was valid JSON-RPC 2.0
      expect(mcp.rawStdoutLines).toHaveLength(1);
      for (const line of mcp.rawStdoutLines) {
        const parsed = JSON.parse(line);
        expect(parsed.jsonrpc).toBe('2.0');
        expect(line).not.toContain('NOISY_');
        expect(line).not.toContain(secretPat);
        expect(line).not.toContain('supersecret999');
      }

      // All noisy calls landed on stderr with secrets redacted
      const errOut = mcp.getStderr();
      expect(errOut).toContain('NOISY_LOG');
      expect(errOut).toContain('NOISY_INFO');
      expect(errOut).toContain('NOISY_DEBUG');
      expect(errOut).toContain('NOISY_RAW_STDOUT');
      expect(errOut).toContain('scs_pat_***');
      expect(errOut).toContain('https://files.scswiki.com/scs-quarantine/att-1');
      expect(errOut).not.toContain(secretPat);
      expect(errOut).not.toContain('supersecret999');
    });
  });

  describe('全部 9 个 MCP 工具、长页面分段、45s 慢速上传窗口、附件替换与提交对账', () => {
    async function callMcpTool(
      mcp: ReturnType<typeof startMcp>,
      id: number | string,
      name: string,
      args: Record<string, unknown>,
    ) {
      mcp.sendJson({
        jsonrpc: '2.0',
        id,
        method: 'tools/call',
        params: { _meta: modernMeta(), name, arguments: args },
      });
      const frame = (await mcp.nextFrame()) as {
        id: number | string;
        result: {
          isError: boolean;
          structuredContent: Record<string, unknown>;
          content: Array<{ type: string; text: string }>;
        };
      };
      expect(frame.id).toBe(id);
      expect(JSON.parse(frame.result.content[0].text)).toEqual(frame.result.structuredContent);
      return frame.result;
    }

    it('覆盖 whoami、search、list_courses、get_page_source 长页面分段提示、validate_submission、submit/list/revise 全流程', async () => {
      // 1. Unauthenticated whoami returns tool error (not protocol crash)
      const anonMcp = startMcp();
      const anonWho = await callMcpTool(anonMcp, 1, 'scswiki_whoami', {});
      expect(anonWho.isError).toBe(true);
      expect(anonWho.structuredContent).toMatchObject({
        error: { code: 'token_invalid', retryable: false },
      });
      await anonMcp.closeAndExpectZero();

      // 2. Signed-in session exercising all public & authenticated tools
      const issued = fake.issueToken({ name: 'MCP 助手令牌' });
      const mcp = startMcp({ token: issued.token });
      let seq = 1;

      const who = await callMcpTool(mcp, seq++, 'scswiki_whoami', {});
      expect(who.isError).toBe(false);
      expect(who.structuredContent).toMatchObject({
        user: { handle: 'student-one' },
        token: { id: issued.id, name: 'MCP 助手令牌' },
      });

      const searched = await callMcpTool(mcp, seq++, 'scswiki_search', {
        query: '操作系统',
        kind: 'material',
        limit: 5,
      });
      expect(searched.isError).toBe(false);
      expect(searched.structuredContent).toMatchObject({ total: 1, degraded: false });

      const allCourses = await callMcpTool(mcp, seq++, 'scswiki_list_courses', {});
      expect(allCourses.isError).toBe(false);
      expect(allCourses.structuredContent).toMatchObject({
        items: expect.arrayContaining([
          {
            courseKey: 'computer-os',
            title: '计算机操作系统',
            categories: ['知识点笔记', '实验参考'],
          },
        ]),
      });

      const oneCourse = await callMcpTool(mcp, seq++, 'scswiki_list_courses', {
        courseKey: 'computer-os',
      });
      expect(oneCourse.isError).toBe(false);
      expect(oneCourse.structuredContent).toMatchObject({
        courseKey: 'computer-os',
        categories: expect.arrayContaining([
          expect.objectContaining({ title: '知识点笔记', resources: ['操作系统总复习提纲'] }),
        ]),
      });

      const missingCourse = await callMcpTool(mcp, seq++, 'scswiki_list_courses', {
        courseKey: 'unknown-course',
      });
      expect(missingCourse.isError).toBe(true);
      expect(missingCourse.structuredContent).toMatchObject({
        error: { code: 'course_not_found' },
      });

      // Long page segmentation with offset / maxChars / nextOffset + content[1] hint
      const longBody =
        '# 长页面标题\n\n' + '这是一段用于分段读取验证的中文与符号📘内容。\n'.repeat(110);
      const expectedTotalChars = Array.from(longBody).length;
      expect(expectedTotalChars).toBeGreaterThan(2000);
      const seededLong = fake.setPage('/study/roadmap', { body: longBody });

      const part1 = await callMcpTool(mcp, seq++, 'scswiki_get_page_source', {
        page: '#ST-RD',
        offset: 0,
        maxChars: 1000,
      });
      expect(part1.isError).toBe(false);
      expect(part1.structuredContent).toMatchObject({
        path: '/study/roadmap',
        baseCommit: seededLong.baseCommit,
        baseSha256: seededLong.baseSha256,
        totalChars: expectedTotalChars,
        nextOffset: 1000,
      });
      expect(part1.content).toHaveLength(2);
      expect(part1.content[1].text).toContain('nextOffset');
      expect(part1.content[1].text).toContain('page_revision');

      const part2 = await callMcpTool(mcp, seq++, 'scswiki_get_page_source', {
        page: '/study/roadmap',
        offset: 1000,
        maxChars: 1000,
      });
      expect(part2.structuredContent.nextOffset).toBe(2000);
      expect(part2.content).toHaveLength(2);

      const part3 = await callMcpTool(mcp, seq++, 'scswiki_get_page_source', {
        page: '/study/roadmap',
        offset: 2000,
        maxChars: 1000,
      });
      expect(part3.structuredContent.nextOffset).toBeNull();
      expect(part3.content).toHaveLength(1);
      const reconstructed =
        String(part1.structuredContent.body) +
        String(part2.structuredContent.body) +
        String(part3.structuredContent.body);
      expect(reconstructed).toBe(longBody);

      // scswiki_validate_submission: format schema mode & payload + bodyPath mode
      const schemaOnly = await callMcpTool(mcp, seq++, 'scswiki_validate_submission', {
        type: 'page_revision',
      });
      expect(schemaOnly.isError).toBe(false);
      expect(schemaOnly.structuredContent).toHaveProperty('schema');
      expect(schemaOnly.structuredContent).toHaveProperty('example');
      expect(schemaOnly.structuredContent).toHaveProperty('rules');

      const answerMd = join(workDir, 'faq-answer.md');
      await writeFile(answerMd, '宿舍楼夜间正常供电不断网，具体节假日安排以宿管通知为准。');
      const { answer: _unusedAnswer, ...faqWithoutAnswer } = validPayloads.faq;
      const validated = await callMcpTool(mcp, seq++, 'scswiki_validate_submission', {
        type: 'faq_guide',
        payload: faqWithoutAnswer,
        bodyPath: answerMd,
      });
      expect(validated.isError).toBe(false);
      expect(validated.structuredContent).toMatchObject({ ok: true, issues: [] });

      // scswiki_submit_contribution: submit: true without confirmPrivacy/confirmLicense saves draft & returns confirmation_required
      const missingConfirm = await callMcpTool(mcp, seq++, 'scswiki_submit_contribution', {
        payload: faqWithoutAnswer,
        bodyPath: answerMd,
        submit: true,
        confirmPrivacy: true,
        confirmLicense: false,
      });
      expect(missingConfirm.isError).toBe(true);
      expect(missingConfirm.structuredContent).toMatchObject({
        error: {
          code: 'confirmation_required',
          details: { submissionId: expect.any(String), lockVersion: 1 },
        },
      });
      const savedDraftId = (
        missingConfirm.structuredContent.error as {
          details: { submissionId: string; lockVersion: number };
        }
      ).details.submissionId;
      expect(fake.getSubmission(savedDraftId)?.status).toBe('draft');

      // scswiki_list_my_submissions: list & detail
      const myList = await callMcpTool(mcp, seq++, 'scswiki_list_my_submissions', {
        status: 'draft',
      });
      expect(myList.isError).toBe(false);
      const listItems = myList.structuredContent.items as Array<Record<string, unknown>>;
      expect(listItems.some((item) => item.id === savedDraftId && !('payload' in item))).toBe(true);

      const myDetail = await callMcpTool(mcp, seq++, 'scswiki_list_my_submissions', {
        submissionId: savedDraftId,
      });
      expect(myDetail.isError).toBe(false);
      expect(myDetail.structuredContent).toMatchObject({
        id: savedDraftId,
        lockVersion: 1,
        payload: expect.objectContaining({ type: 'faq_guide' }),
      });

      // scswiki_revise_submission: stale lockVersion -> version_conflict
      const conflictRev = await callMcpTool(mcp, seq++, 'scswiki_revise_submission', {
        submissionId: savedDraftId,
        lockVersion: 99,
      });
      expect(conflictRev.isError).toBe(true);
      expect(conflictRev.structuredContent).toMatchObject({
        error: { code: 'version_conflict' },
      });

      // scswiki_submit_contribution: course_material with submit: true on first call -> attachments_required
      const cmSubmitFirst = await callMcpTool(mcp, seq++, 'scswiki_submit_contribution', {
        payload: { type: 'course_material', courseKey: 'computer-os' },
        submit: true,
        confirmPrivacy: true,
        confirmLicense: true,
      });
      expect(cmSubmitFirst.isError).toBe(true);
      expect(cmSubmitFirst.structuredContent).toMatchObject({
        error: { code: 'attachments_required' },
      });

      // scswiki_submit_contribution: stale baseSha256 on page_revision -> base_outdated naming scswiki_get_page_source
      const faqPage = fake.getPage('/start/faq')!;
      const stalePr = await callMcpTool(mcp, seq++, 'scswiki_submit_contribution', {
        payload: {
          type: 'page_revision',
          pagePath: '/start/faq',
          baseCommit: faqPage.baseCommit,
          baseSha256: '0'.repeat(64),
          proposedBody: '# 新生常见问题\n\n使用过期哈希尝试提交的修改正文内容。',
          summary: '测试过期哈希拦截',
          reason: '验证必须先调用 scswiki_get_page_source',
          sourceUrls: ['https://scswiki.com/notices/1'],
        },
      });
      expect(stalePr.isError).toBe(true);
      expect(stalePr.structuredContent).toMatchObject({
        error: {
          code: 'base_outdated',
          message: expect.stringContaining('scswiki_get_page_source'),
        },
      });

      // scswiki_revise_submission: submit existing draft with confirmations
      const submitted = await callMcpTool(mcp, seq++, 'scswiki_revise_submission', {
        submissionId: savedDraftId,
        lockVersion: 1,
        creditMode: 'anonymous',
        submit: true,
        confirmPrivacy: true,
        confirmLicense: true,
      });
      expect(submitted.isError).toBe(false);
      expect(submitted.structuredContent).toMatchObject({
        submissionId: savedDraftId,
        status: 'submitted',
      });
      expect(fake.getSubmission(savedDraftId)).toMatchObject({
        status: 'submitted',
        creditMode: 'anonymous',
        submittedVia: 'mcp',
      });

      await mcp.closeAndExpectZero();
    });

    it('scswiki_upload_attachment 支持 45s 慢速上传后台续传窗口、{ attachmentId } 轮询与跨进程孤儿清理', async () => {
      const token = fake.issueToken().token;

      // Part A: Exact 45s window (`UPLOAD_WINDOW_MS = 45_000`) via time-scaled `callTool`
      timerControl.scale = 0.005; // 45_000ms -> 225ms
      const api = new Api('mcp', fake.apiUrl, new AbortController().signal, token);
      const draftCreated = await callTool(api, [workDir], 'scswiki_submit_contribution', {
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      expect(draftCreated.isError).toBe(false);
      const subId = (draftCreated.structuredContent as { submissionId: string }).submissionId;

      const slowPdf = join(workDir, 'slow-window.pdf');
      await writeFile(slowPdf, samplePdf('slow-45s'));
      const paused = fake.pauseNextUpload();

      const firstCallPromise = callTool(api, [workDir], 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: slowPdf,
      });
      const startedInfo = await paused.started;
      const firstResult = await firstCallPromise;
      expect(firstResult.isError).toBe(false);
      expect(JSON.parse(firstResult.content[0].text)).toEqual(firstResult.structuredContent);
      expect(firstResult.structuredContent).toEqual({
        attachmentId: startedInfo.attachmentId,
        state: 'uploading',
        fileName: 'slow-window.pdf',
        sizeBytes: samplePdf('slow-45s').length,
        rejectCode: null,
      });

      // Release the paused PUT in the background and poll via `{ attachmentId }`
      paused.release();
      const secondResult = await callTool(api, [workDir], 'scswiki_upload_attachment', {
        attachmentId: startedInfo.attachmentId,
      });
      expect(secondResult.isError).toBe(false);
      expect(secondResult.structuredContent).toMatchObject({
        attachmentId: startedInfo.attachmentId,
        state: 'ready',
        rejectCode: null,
      });
      timerControl.scale = 1;

      // Part B: Real stdio subprocess `{ attachmentId }` scan polling + killed MCP process orphan cleanup
      const mcp1 = startMcp({ token });
      const draft2Res = await callMcpTool(mcp1, 1, 'scswiki_submit_contribution', {
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const sub2Id = draft2Res.structuredContent.submissionId as string;

      // Invalid upload arguments check
      const badCombo = await callMcpTool(mcp1, 2, 'scswiki_upload_attachment', {
        attachmentId: startedInfo.attachmentId,
        filePath: slowPdf,
      });
      expect(badCombo.isError).toBe(true);
      expect(badCombo.structuredContent).toMatchObject({ error: { code: 'validation_failed' } });

      // Seed a scanning attachment to test `{ attachmentId }` polling over real stdio subprocess
      const scanningAtt = fake.seedAttachment({
        submissionId: sub2Id,
        fileName: 'seeded-scan.pdf',
        sizeBytes: 120,
        status: 'scanning',
        pollsBeforeTerminal: 1,
        targetStatus: 'quarantined',
      });
      const polledReady = await callMcpTool(mcp1, 3, 'scswiki_upload_attachment', {
        attachmentId: scanningAtt.id,
      });
      expect(polledReady.isError).toBe(false);
      expect(polledReady.structuredContent).toMatchObject({
        attachmentId: scanningAtt.id,
        state: 'ready',
      });

      // Kill MCP process mid-upload, then restart new MCP process and verify orphaned pending_upload is deleted
      const interruptedPdf = join(workDir, 'interrupted.pdf');
      await writeFile(interruptedPdf, samplePdf('interrupted'));
      const stalled = fake.pauseNextUpload();
      mcp1.sendJson({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'scswiki_upload_attachment',
          arguments: { submissionId: sub2Id, filePath: interruptedPdf },
        },
      });
      const { attachmentId: orphanId } = await stalled.started;
      const closed1 = once(mcp1.child, 'close');
      mcp1.child.kill('SIGKILL');
      await closed1;
      stalled.release();
      expect(fake.getAttachment(orphanId)?.status).toBe('pending_upload');

      const mcp2 = startMcp({ token });
      const retried = await callMcpTool(mcp2, 1, 'scswiki_upload_attachment', {
        submissionId: sub2Id,
        filePath: interruptedPdf,
      });
      expect(retried.isError).toBe(false);
      expect(retried.structuredContent.state).toBe('ready');
      expect(fake.getAttachment(orphanId)?.status).toBe('deleted');
      await mcp2.closeAndExpectZero();
    });

    it('支持 replaceAttachmentId 非本稿附件 not_found、未超限先传后删、超限（5 文件与 >150 MiB）先删后传及提交前对账 removedAttachments', async () => {
      const token = fake.issueToken().token;
      const mcp = startMcp({ token });
      let seq = 1;

      const d1 = await callMcpTool(mcp, seq++, 'scswiki_submit_contribution', {
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const subId = d1.structuredContent.submissionId as string;

      const otherSub = fake.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const foreignAtt = fake.seedAttachment({
        submissionId: otherSub.id,
        fileName: 'foreign.pdf',
        sizeBytes: 200,
      });

      const f1Path = join(workDir, 'keep.pdf');
      const f2Path = join(workDir, 'old.pdf');
      const f3Path = join(workDir, 'new.pdf');
      const fDropPath = join(workDir, 'drop.pdf');
      await writeFile(f1Path, samplePdf('keep'));
      await writeFile(f2Path, samplePdf('old'));
      await writeFile(f3Path, samplePdf('new'));
      await writeFile(fDropPath, samplePdf('drop'));

      // 1. replaceAttachmentId belonging to another submission -> not_found
      const foreignReplace = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: f1Path,
        replaceAttachmentId: foreignAtt.id,
      });
      expect(foreignReplace.isError).toBe(true);
      expect(foreignReplace.structuredContent).toMatchObject({ error: { code: 'not_found' } });
      expect(fake.getAttachment(foreignAtt.id)?.status).toBe('quarantined');

      // Upload keep.pdf, old.pdf, and drop.pdf
      const upKeep = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: f1Path,
      });
      const upOld = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: f2Path,
      });
      const upDrop = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: fDropPath,
      });
      const keepId = upKeep.structuredContent.attachmentId as string;
      const oldId = upOld.structuredContent.attachmentId as string;
      const dropId = upDrop.structuredContent.attachmentId as string;

      // 2. Within limit replacement: if scan rejects new file, old file stays quarantined!
      fake.enqueueScanOutcome({ status: 'rejected', rejectCode: 'corrupt' });
      const failedReplace = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: f3Path,
        replaceAttachmentId: oldId,
      });
      expect(failedReplace.isError).toBe(true);
      expect(failedReplace.structuredContent).toMatchObject({
        state: 'rejected',
        rejectCode: 'corrupt',
      });
      expect(fake.getAttachment(oldId)?.status).toBe('quarantined');
      // Clean up the rejected attempt via submit reconciliation later, or delete it via replace:
      const failedAttId = failedReplace.structuredContent.attachmentId as string;
      expect(fake.getAttachment(failedAttId)?.status).toBe('rejected');

      // Now replace oldId with good f3Path (within 5-file limit: 4 linked + 1 new = 5 <= 5 -> upload-first-then-delete)
      fake.requests.length = 0;
      const goodReplace = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: subId,
        filePath: f3Path,
        replaceAttachmentId: oldId,
      });
      expect(goodReplace.isError).toBe(false);
      expect(goodReplace.structuredContent.state).toBe('ready');
      const newId = goodReplace.structuredContent.attachmentId as string;
      expect(fake.getAttachment(oldId)?.status).toBe('deleted');

      const postAttIdx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path === ROUTES.attachments,
      );
      const completeAttIdx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path === ROUTES.attachmentComplete(newId),
      );
      const delOldIdx = fake.requests.findIndex(
        (r) => r.method === 'DELETE' && r.path === ROUTES.attachment(oldId),
      );
      expect(postAttIdx).toBeGreaterThanOrEqual(0);
      expect(completeAttIdx).toBeGreaterThan(postAttIdx);
      expect(delOldIdx).toBeGreaterThan(completeAttIdx);

      // 3. Safety check (§3.4 rule 3): submit: true WITHOUT payload when files[] is not filled yet -> attachments_required & deletes NOTHING
      const curSub = fake.getSubmission(subId)!;
      const prematureSubmit = await callMcpTool(mcp, seq++, 'scswiki_revise_submission', {
        submissionId: subId,
        lockVersion: curSub.lockVersion,
        submit: true,
        confirmPrivacy: true,
        confirmLicense: true,
      });
      expect(prematureSubmit.isError).toBe(true);
      expect(prematureSubmit.structuredContent).toMatchObject({
        error: { code: 'attachments_required' },
      });
      expect(fake.getAttachment(keepId)?.status).toBe('quarantined');
      expect(fake.getAttachment(newId)?.status).toBe('quarantined');
      expect(fake.getAttachment(dropId)?.status).toBe('quarantined');

      // 4. Pre-submit reconciliation: submit listing ONLY keepId and newId -> deletes drop.pdf & failed new.pdf, returns removedAttachments!
      const finalRevise = await callMcpTool(mcp, seq++, 'scswiki_revise_submission', {
        submissionId: subId,
        lockVersion: fake.getSubmission(subId)!.lockVersion,
        payload: {
          type: 'course_material',
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '操作系统完整复习资料包',
          description: '包含核心章节总结与习题解析。',
          files: [
            { attachmentId: keepId, title: '核心笔记' },
            { attachmentId: newId, title: '修订讲义' },
          ],
          rights: { basis: 'author', statement: '本人编写，同意公开。' },
        },
        submit: true,
        confirmPrivacy: true,
        confirmLicense: true,
      });
      expect(finalRevise.isError).toBe(false);
      expect(finalRevise.structuredContent).toMatchObject({
        submissionId: subId,
        status: 'submitted',
        removedAttachments: expect.arrayContaining(['drop.pdf', 'new.pdf']),
      });
      expect(fake.getAttachment(dropId)?.status).toBe('deleted');
      expect(fake.getAttachment(failedAttId)?.status).toBe('deleted');
      expect(fake.getAttachment(keepId)?.status).toBe('quarantined');
      expect(fake.getAttachment(newId)?.status).toBe('quarantined');

      // 5. Over-limit replacement (> 150 MiB combined & 5-file limit): delete-first-then-upload + attachment_limit hint
      const capSub = fake.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const bigExisting = Array.from({ length: 5 }, (_, i) =>
        fake.seedAttachment({
          submissionId: capSub.id,
          fileName: `big-${i + 1}.zip`,
          sizeBytes: 30 * 1024 * 1024, // 5 * 30 MiB = 150 MiB
          status: 'quarantined',
        }),
      );
      const repZip = join(workDir, 'replacement.zip');
      await writeFile(repZip, sampleZip('replace-over-limit'));

      // Without replaceAttachmentId -> attachment_limit error mentions replaceAttachmentId
      const overLimitErr = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: capSub.id,
        filePath: repZip,
      });
      expect(overLimitErr.isError).toBe(true);
      expect(overLimitErr.structuredContent).toMatchObject({
        error: {
          code: 'attachment_limit',
          message: expect.stringContaining('replaceAttachmentId'),
        },
      });

      // With replaceAttachmentId -> deletes big-5.zip BEFORE POST /attachments
      fake.requests.length = 0;
      const overLimitOk = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: capSub.id,
        filePath: repZip,
        replaceAttachmentId: bigExisting[4].id,
      });
      expect(overLimitOk.isError).toBe(false);
      expect(overLimitOk.structuredContent.state).toBe('ready');
      const delBigIdx = fake.requests.findIndex(
        (r) => r.method === 'DELETE' && r.path === ROUTES.attachment(bigExisting[4].id),
      );
      const postRepIdx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path === ROUTES.attachments,
      );
      expect(delBigIdx).toBeGreaterThanOrEqual(0);
      expect(postRepIdx).toBeGreaterThan(delBigIdx);

      // §3.4 rule 2: the old file had to go first, so a failed upload has to say that it is gone
      const hintOf = (reply: { content: { text: string }[] }) => reply.content[1]?.text ?? '';
      fake.enqueueUploadBehavior({ kind: 'storage_error', status: 503 });
      const lost = await callMcpTool(mcp, seq++, 'scswiki_upload_attachment', {
        submissionId: capSub.id,
        filePath: repZip,
        replaceAttachmentId: bigExisting[3].id,
      });
      expect(lost.structuredContent.state).toBe('failed');
      expect(fake.getAttachment(bigExisting[3].id)?.status).toBe('deleted');
      expect(hintOf(lost)).toContain('旧文件 big-4.zip 已在上传前删除');
      expect(hintOf(lost)).toContain('HTTP 503');

      await mcp.closeAndExpectZero();
    });

    it('扫描状态查询失败后，用同一 attachmentId 再次调用可恢复，先删后传被拒绝时说明旧文件已删除', async () => {
      const mcp = startMcp({ token: fake.issueToken().token });
      const sub = fake.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const filePath = join(workDir, 'resume.pdf');
      await writeFile(filePath, samplePdf('resume'));
      fake.enqueueScanOutcome({ status: 'quarantined', polls: 1 });
      fake.enqueueFault({
        method: 'GET',
        path: /\/attachments\/[^/]+$/,
        effect: { kind: 'http', status: 500, code: 'internal_error' },
      });
      const first = await callMcpTool(mcp, 1, 'scswiki_upload_attachment', {
        submissionId: sub.id,
        filePath,
      });
      expect(first.structuredContent.state).toBe('failed');
      expect(first.content[1].text).toContain('同一 attachmentId');
      const { attachmentId } = first.structuredContent;
      const again = await callMcpTool(mcp, 2, 'scswiki_upload_attachment', { attachmentId });
      expect(again.structuredContent).toMatchObject({ attachmentId, state: 'ready' });

      const old = Array.from({ length: 4 }, (_, i) =>
        fake.seedAttachment({
          submissionId: sub.id,
          fileName: `old-${i}.pdf`,
          sizeBytes: 100,
          status: 'quarantined',
        }),
      );
      fake.enqueueFault({
        method: 'POST',
        path: ROUTES.attachments,
        effect: { kind: 'http', status: 409, code: 'duplicate_file' },
      });
      const refused = await callMcpTool(mcp, 3, 'scswiki_upload_attachment', {
        submissionId: sub.id,
        filePath,
        replaceAttachmentId: old[0].id,
      });
      expect(fake.getAttachment(old[0].id)?.status).toBe('deleted');
      expect(refused.structuredContent).toMatchObject({
        error: {
          code: 'duplicate_file',
          message: expect.stringContaining('旧文件 old-0.pdf 已在上传前删除'),
        },
      });
      await mcp.closeAndExpectZero();
    });
  });

  describe('notifications/cancelled 取消在途请求与 stdin 关闭优雅退出', () => {
    it('收到 notifications/cancelled 立即中止底层在途 HTTP 请求且不回包，重复 id 拦截，stdin 关闭 2s 内退出 0', async () => {
      const mcp = startMcp();
      const started = deferred<void>();
      const aborted = deferred<void>();

      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogSearch,
        effect: {
          kind: 'hang',
          onStart: () => started.resolve(),
          onAbort: () => aborted.resolve(),
        },
      });

      // Start slow request id: 'cancel-me'
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'cancel-me',
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'scswiki_search',
          arguments: { query: '挂起请求' },
        },
      });
      await started.promise;

      // Duplicate active tools/call request id -> -32600 while 'cancel-me' is still active
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'cancel-me',
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'scswiki_whoami',
          arguments: {},
        },
      });
      expect(await mcp.nextFrame()).toMatchObject({
        jsonrpc: '2.0',
        id: 'cancel-me',
        error: { code: -32600 },
      });

      // Cancel 'cancel-me'
      mcp.sendJson({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 'cancel-me', reason: '用户取消' },
      });
      await aborted.promise;

      // Follow-up request receives its own response immediately (proving no stray response was emitted for 'cancel-me')
      mcp.sendJson({
        jsonrpc: '2.0',
        id: 'after-cancel',
        method: 'tools/call',
        params: {
          _meta: modernMeta(),
          name: 'scswiki_search',
          arguments: { query: '操作系统' },
        },
      });
      const next = (await mcp.nextFrame()) as { id: string; result: { isError: boolean } };
      expect(next.id).toBe('after-cancel');
      expect(next.result.isError).toBe(false);

      // stdin close -> exit 0 within 2s
      await mcp.closeAndExpectZero(2000);
    });

    it('当账号已有 changes_requested 退回工单时，scswiki_submit_contribution 返回非阻塞 hint 引导改用 scswiki_revise_submission', async () => {
      const token = fake.issueToken().token;
      const returned = fake.seedSubmission({
        payload: validPayloads.faq,
        status: 'changes_requested',
        submittedVia: 'mcp',
      });
      const expectedCode = `#SUB-${returned.id
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .slice(-6)}`;

      const api = new Api('mcp', fake.apiUrl, new AbortController().signal, token);
      const created = await callTool(api, [workDir], 'scswiki_submit_contribution', {
        payload: validPayloads.faq,
      });
      expect(created.isError).toBe(false);
      expect(created.structuredContent).toMatchObject({
        status: 'draft',
        warnings: expect.arrayContaining([
          expect.objectContaining({
            code: 'open_changes_requested',
          }),
        ]),
      });
      expect(created.content).toHaveLength(2);
      expect(created.content[1]?.text).toContain(expectedCode);
      expect(created.content[1]?.text).toContain(returned.id);
      expect(created.content[1]?.text).toContain('scswiki_revise_submission');
    });
  });
});
