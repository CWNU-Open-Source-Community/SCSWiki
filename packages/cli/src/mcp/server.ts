import { once } from 'node:events';
import type { Api } from '../core/api';
import { instructions, tools } from './schemas';
import { callTool, isTool } from './tools';

const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const version = '2026-07-28';
const protocolKey = 'io.modelcontextprotocol/protocolVersion';
const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
const capabilities = { tools: {} };
const cache = { ttlMs: 3_600_000, cacheScope: 'public' };

type Id = string | number;
const isId = (value: unknown): value is Id =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function error(id: Id | undefined, code: number, message: string, data?: object) {
  return { jsonrpc: '2.0', id, error: { code, message, data } };
}

// Bound memory even when a peer never terminates an oversized line. Decode only complete
// frames so a UTF-8 character split across two reads survives intact. Allow one extra CR.
const maxLine = 4 * 1024 * 1024;
async function* frames() {
  const buffer = Buffer.allocUnsafe(maxLine + 1);
  let size = 0;
  for await (const chunk of process.stdin) {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      if (size + end - start <= buffer.length) chunk.copy(buffer, size, start, end);
      size += end - start;
      if (lf < 0) break;
      if (size <= buffer.length && size > 0 && buffer[size - 1] === 13) size--;
      yield size > maxLine ? undefined : buffer.subarray(0, size);
      size = 0;
      start = lf + 1;
    }
  }
}

export async function serve(
  api: Api,
  allowDirs: string[],
  write: typeof process.stdout.write,
  shutdown: AbortController,
): Promise<void> {
  const serverInfo = { name: 'scswiki', version: api.version };
  const modernResult = {
    resultType: 'complete',
    _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
  };
  const active = new Map<Id, AbortController>();
  let negotiated: string | undefined;

  async function handle(message: unknown) {
    const id = isObject(message) && isId(message.id) ? message.id : undefined;
    if (
      !isObject(message) ||
      message.jsonrpc !== '2.0' ||
      typeof message.method !== 'string' ||
      ('id' in message && id === undefined)
    ) {
      return error(id, -32600, '无效的 JSON-RPC 请求。');
    }
    const { method, params = {} } = message;
    if (id === undefined) {
      if (method === 'notifications/cancelled' && isObject(params) && isId(params.requestId)) {
        active.get(params.requestId)?.abort();
      }
      return;
    }
    if (!isObject(params)) return error(id, -32602, 'params 必须是对象。');
    const meta = params._meta ?? {};
    if (!isObject(meta)) return error(id, -32602, '_meta 必须是对象。');
    const modern = protocolKey in meta;
    const ok = (result: object) => ({
      jsonrpc: '2.0',
      id,
      result: modern ? { ...modernResult, ...result } : result,
    });
    if (modern) {
      if (meta[protocolKey] !== version) {
        return error(id, -32022, '不支持该协议版本。', {
          supported: [version],
          requested: meta[protocolKey],
        });
      }
      if (!isObject(meta[capabilitiesKey]))
        return error(id, -32602, '请提供 ' + capabilitiesKey + '。');
      if (method === 'server/discover') {
        return ok({ supportedVersions: [version], capabilities, instructions, ...cache });
      }
    } else {
      if (method === 'ping') return ok({});
      if (method === 'initialize') {
        negotiated = legacy.find((v) => v === params.protocolVersion) ?? legacy[0];
        return ok({ protocolVersion: negotiated, capabilities, serverInfo, instructions });
      }
      if (!negotiated) return error(id, -32602, '请先调用 initialize，或使用 2026-07-28 协议。');
    }
    if (method === 'tools/list') return ok(modern ? { tools, ...cache } : { tools });
    if (method !== 'tools/call') return error(id, -32601, '未知方法。');
    const { name, arguments: args = {} } = params;
    if (!isTool(name) || !isObject(args))
      return error(id, -32602, '未知工具或 arguments 不是对象。');
    if (active.has(id)) return error(id, -32600, '请求编号正在使用。');

    const request = new AbortController();
    active.set(id, request);
    try {
      const result = await callTool(api.withSignal(request.signal), allowDirs, name, args);
      if (!request.signal.aborted && !shutdown.signal.aborted) return ok(result);
    } finally {
      // An attachment may still be uploading after the call's 45 s wait. Only cancellation
      // or process shutdown may abort its signal.
      active.delete(id);
    }
  }

  async function dispatch(message: unknown) {
    if (!Array.isArray(message)) return handle(message);
    if (negotiated !== '2025-03-26' || !message.length)
      return error(undefined, -32600, '无效的批量请求。');
    const replies = (await Promise.all(message.map(handle))).filter(Boolean);
    if (replies.length) return replies;
  }

  function stop() {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    process.stdin.destroy();
    // A slow socket or a peer that no longer drains stdout must not hold the server open.
    setTimeout(() => process.exit(0), 1500).unref();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.stdout.on('error', stop);

  let writing = Promise.resolve();
  function send(reply: unknown) {
    if (!reply || shutdown.signal.aborted) return;
    writing = writing
      .then(async () => {
        if (!write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain');
      })
      .catch(stop);
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for await (const frame of frames()) {
      if (shutdown.signal.aborted) break;
      if (!frame) send(error(undefined, -32600, '单行请求不能超过 4 MiB。'));
      else {
        try {
          // Never await tool work here. A cancellation can arrive on the very next line.
          void dispatch(JSON.parse(decoder.decode(frame))).then(send, () =>
            send(error(undefined, -32603, '请求处理失败。')),
          );
        } catch {
          send(error(undefined, -32700, '无法解析 JSON。'));
        }
      }
      await writing;
    }
    await Promise.resolve();
    await Promise.resolve();
    await writing;
  } catch (err) {
    if (!shutdown.signal.aborted) throw err;
  } finally {
    stop();
    await writing;
  }
}
