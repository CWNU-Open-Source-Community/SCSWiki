import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { bindCodeAlphabet } from '@scswiki/shared';
import { expect, vi } from 'vitest';

type Json = Record<string, unknown>;
const userCode = new RegExp(`[${bindCodeAlphabet}]{4}-[${bindCodeAlphabet}]{4}`);
const modernVersion = '2026-07-28';
const legacyVersion = '2025-11-25';
export type Era = 'legacy' | 'modern';

function checkOutput(text: string) {
  if (/scs_pat_[A-Za-z0-9_-]{43}|X-Amz-Signature=/i.test(text))
    throw new Error('进程输出泄露了访问令牌或上传签名');
  return text;
}

export class PackedCli {
  private children = new Set<ChildProcessWithoutNullStreams>();
  readonly config: string;
  constructor(
    private bin: string,
    readonly cwd: string,
    private api: string,
    private token?: string,
  ) {
    this.config = join(cwd, 'config');
  }

  private start(args: string[]) {
    const child = spawn(process.execPath, [this.bin, ...args], {
      cwd: this.cwd,
      env: {
        PATH: process.env.PATH,
        HOME: this.cwd,
        SCSWIKI_CONFIG_DIR: this.config,
        SCSWIKI_API_URL: this.api,
        SCSWIKI_TOKEN: this.token,
      },
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });
    this.children.add(child);
    child.once('close', () => this.children.delete(child));
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', (part) => {
      diagnostics += part;
    });
    return { child, diagnostics: () => checkOutput(diagnostics), closed: once(child, 'close') };
  }

  async stop() {
    await Promise.all(
      Array.from(this.children, async (child) => {
        const closed = once(child, 'close');
        child.kill('SIGKILL');
        await closed;
      }),
    );
  }

  async run(args: string[], exit = 0, authorize?: (code: string) => Promise<void>) {
    const { child, diagnostics, closed } = this.start([...args, '--json']);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (part) => {
      stdout += part;
    });
    child.stdin.end();
    if (authorize) {
      const code = await vi.waitFor(
        () => {
          const code = diagnostics().match(userCode)?.[0];
          if (!code) throw new Error('未在 stderr 中找到设备代码：' + diagnostics());
          return code;
        },
        { timeout: 10_000 },
      );
      await authorize(code);
    }
    const [status] = await closed;
    expect(status, diagnostics() + checkOutput(stdout)).toBe(exit);
    return JSON.parse(stdout) as Json;
  }

  async mcp(era: Era = 'modern') {
    const { child, diagnostics, closed } = this.start(['mcp', '--allow-dir', this.cwd]);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[
      Symbol.asyncIterator
    ]();
    let id = 0;
    const send = (method: string, params: Json) => {
      if (era === 'modern') {
        params._meta = {
          'io.modelcontextprotocol/protocolVersion': modernVersion,
          'io.modelcontextprotocol/clientCapabilities': {},
        };
      }
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    };
    const request = async (method: string, params: Json) => {
      send(method, params);
      const line = await lines.next();
      if (line.done) throw new Error('MCP 意外退出：' + diagnostics());
      const response = JSON.parse(checkOutput(line.value));
      expect(response).toMatchObject({ jsonrpc: '2.0', id, result: expect.any(Object) });
      if (era === 'modern') expect(response.result.resultType).toBe('complete');
      return response.result;
    };
    if (era === 'modern') {
      const discovered = await request('server/discover', {});
      expect(discovered.supportedVersions).toContain(modernVersion);
    } else {
      const initialized = await request('initialize', {
        protocolVersion: legacyVersion,
        capabilities: {},
        clientInfo: { name: 'g7', version: '1.0.0' },
      });
      expect(initialized.protocolVersion).toBe(legacyVersion);
      child.stdin.write(
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
      );
    }

    return {
      async call(name: string, args: Json, error = false) {
        const result = await request('tools/call', { name, arguments: args });
        const data = result.structuredContent;
        expect(JSON.parse(result.content[0].text)).toEqual(data);
        expect(result.isError === true, JSON.stringify(data)).toBe(error);
        return data as Json;
      },
      async interruptUpload(args: Json, waitForData: () => Promise<void>) {
        send('tools/call', { name: 'scswiki_upload_attachment', arguments: args });
        await waitForData();
        child.kill('SIGKILL');
        expect((await closed)[1]).toBe('SIGKILL');
      },
      async close() {
        child.stdin.end();
        expect((await closed)[0], diagnostics()).toBe(0);
        expect((await lines.next()).done).toBe(true);
      },
    };
  }
}
export type Mcp = Awaited<ReturnType<PackedCli['mcp']>>;
