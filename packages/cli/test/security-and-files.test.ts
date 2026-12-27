import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  open,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { ROUTES, createAttachmentResponseSchema } from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Api, CliError, redact } from '../src/core/api';
import { apiOrigin, safeUrl, saveCredential } from '../src/core/config';
import { openFile, putFile, readBody } from '../src/core/files';
import { buildBin } from './bin';
import {
  generatePat,
  sampleJpg,
  samplePdf,
  samplePng,
  sampleWebp,
  sampleZip,
  startFakeApi,
  type FakeApi,
} from './fake-api';

describe('凭据权限、按 Origin 隔离令牌、脱敏与本地文件安全策略测试', () => {
  let rootDir: string;
  let binPath: string;
  let fakeA: FakeApi;
  let fakeB: FakeApi;
  let workDir: string;
  let configDir: string;

  beforeAll(async () => {
    binPath = await buildBin();
    rootDir = await mkdtemp(join(tmpdir(), 'scswiki-sec-suite-'));
  });

  beforeEach(async () => {
    fakeA = await startFakeApi();
    fakeB = await startFakeApi();
    workDir = await mkdtemp(join(rootDir, 'work-'));
    configDir = join(workDir, 'config');
  });

  afterEach(async () => {
    expect(fakeA.faults).toEqual([]);
    expect(fakeB.faults).toEqual([]);
    await Promise.all([fakeA.close(), fakeB.close()]);
  });

  afterAll(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  async function runCli(
    args: string[],
    opts: {
      apiUrl?: string;
      configDir?: string;
      token?: string;
      stdin?: string;
      cwd?: string;
    } = {},
  ) {
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: opts.cwd ?? workDir,
      SCSWIKI_CONFIG_DIR: opts.configDir ?? configDir,
      SCSWIKI_API_URL: opts.apiUrl ?? fakeA.apiUrl,
    };
    if (opts.token !== undefined) env.SCSWIKI_TOKEN = opts.token;
    const child = spawn(process.execPath, [binPath, ...args], {
      cwd: opts.cwd ?? workDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => {
      stdout += c;
    });
    child.stderr.setEncoding('utf8').on('data', (c: string) => {
      stderr += c;
    });
    if (opts.stdin !== undefined) child.stdin.write(opts.stdin);
    child.stdin.end();
    const [exit] = (await once(child, 'close')) as [number | null];
    return { exit, stdout, stderr };
  }

  describe('凭据权限（0700/0600 与 0644 拒绝）、Origin 隔离、环境变量覆盖、脱敏与 HTTPS 约束', () => {
    it('目录 0700 与文件 0600 落盘，POSIX 下 0644 或软链接凭据拒绝读取（退出码 3 且提示 chmod 600）', async () => {
      const issued = fakeA.issueToken();
      const loginRes = await runCli(['login', '--token-stdin'], {
        stdin: issued.token + '\n',
      });
      expect(loginRes.exit, loginRes.stderr).toBe(0);

      const credFile = join(configDir, 'credentials.json');
      if (process.platform !== 'win32') {
        expect((await stat(configDir)).mode & 0o777).toBe(0o700);
        expect((await stat(credFile)).mode & 0o777).toBe(0o600);

        // Chmod 0644 -> must refuse with exit 3 and explicitly prompt `chmod 600`
        await chmod(credFile, 0o644);
        const refusedText = await runCli(['whoami']);
        expect(refusedText.exit).toBe(3);
        expect(refusedText.stderr).toContain('chmod 600');

        const refusedJson = await runCli(['whoami', '--json']);
        expect(refusedJson.exit).toBe(3);
        expect(JSON.parse(refusedJson.stdout)).toMatchObject({
          error: {
            code: 'unsafe_credentials',
            message: expect.stringContaining('chmod 600'),
          },
        });

        // Restore 0600 -> works again
        await chmod(credFile, 0o600);
        expect((await runCli(['whoami'])).exit).toBe(0);

        // Symlinked credentials.json -> refused with exit 3
        const moved = join(workDir, 'moved-cred.json');
        await writeFile(moved, '{}', { mode: 0o600 });
        await rm(credFile);
        await symlink(moved, credFile);
        const symlinkRefused = await runCli(['whoami']);
        expect(symlinkRefused.exit).toBe(3);
        expect(symlinkRefused.stderr).toContain('chmod 600');
      }

      // saveCredential repairs a 0755 dedicated directory to 0700
      const customDir = join(workDir, 'custom-cfg');
      await mkdir(customDir, { mode: 0o755 });
      if (process.platform !== 'win32') await chmod(customDir, 0o755);
      const prevCfg = process.env.SCSWIKI_CONFIG_DIR;
      process.env.SCSWIKI_CONFIG_DIR = customDir;
      try {
        await saveCredential(fakeA.apiUrl, {
          token: issued.token,
          tokenId: issued.id,
          handle: 'student-one',
          scopes: issued.scopes,
          expiresAt: issued.expiresAt,
        });
        if (process.platform !== 'win32') {
          expect((await stat(customDir)).mode & 0o777).toBe(0o700);
          expect((await stat(join(customDir, 'credentials.json'))).mode & 0o777).toBe(0o600);
        }
      } finally {
        if (prevCfg === undefined) delete process.env.SCSWIKI_CONFIG_DIR;
        else process.env.SCSWIKI_CONFIG_DIR = prevCfg;
      }
    });

    it('按 API Origin 严格隔离令牌：登录 Origin A 后访问 Origin B、存储主机及 /auth/device/* 绝不发送 Origin A 令牌', async () => {
      const tokenA = fakeA.issueToken({ name: 'Origin A 专属令牌' });
      const loginA = await runCli(['login', '--token-stdin'], {
        apiUrl: fakeA.apiUrl,
        stdin: tokenA.token + '\n',
      });
      expect(loginA.exit).toBe(0);

      // Origin A authenticated command succeeds
      const whoA = await runCli(['whoami', '--json'], { apiUrl: fakeA.apiUrl });
      expect(whoA.exit).toBe(0);

      // Switch to Origin B via --api-url:
      // 1) Public read commands succeed on Origin B with NO Authorization header
      const coursesB = await runCli(['courses', '--api-url', fakeB.apiUrl]);
      expect(coursesB.exit).toBe(0);
      expect(fakeB.requests).toHaveLength(1);
      expect(fakeB.requests[0].headers.authorization).toBeUndefined();

      // 2) Authenticated commands fail locally with exit 3 without sending tokenA to Origin B
      const whoB = await runCli(['whoami', '--api-url', fakeB.apiUrl, '--json']);
      expect(whoB.exit).toBe(3);
      expect(JSON.parse(whoB.stdout)).toMatchObject({ error: { code: 'token_invalid' } });
      expect(fakeB.requests).toHaveLength(1); // No /me/whoami request sent at all!

      // 3) Upload on Origin A never sends tokenA to storage PUT host
      const pdfFile = join(workDir, 'iso.pdf');
      await writeFile(pdfFile, samplePdf('iso'));
      const cmJson = join(workDir, 'iso.json');
      await writeFile(
        cmJson,
        JSON.stringify({
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '隔离测试笔记',
          description: '验证存储服务不接收任何身份凭证。',
          rights: { basis: 'author', statement: '本人编写，同意公开。' },
        }),
      );
      const uploaded = await runCli(
        ['submit', 'course_material', '--file', cmJson, '--attach', pdfFile, '--draft'],
        { apiUrl: fakeA.apiUrl },
      );
      expect(uploaded.exit, uploaded.stderr).toBe(0);
      expect(fakeA.storagePuts).toHaveLength(1);
      expect(fakeA.storagePuts[0].headers.authorization).toBeUndefined();
      expect(fakeA.storagePuts[0].headers.cookie).toBeUndefined();
    });

    it('SCSWIKI_TOKEN 覆盖本机凭据且绝不落盘，非法令牌格式退出码 3', async () => {
      const envToken = fakeA.issueToken({
        handle: 'env-user',
        displayName: '环境变量同学',
        name: 'CI 环境变量令牌',
      });
      const freshConfig = join(workDir, 'empty-cfg');
      const res = await runCli(['whoami', '--json'], {
        configDir: freshConfig,
        token: envToken.token,
      });
      expect(res.exit).toBe(0);
      expect(JSON.parse(res.stdout)).toMatchObject({
        user: { handle: 'env-user', displayName: '环境变量同学' },
        token: { id: envToken.id, name: 'CI 环境变量令牌' },
      });
      // Must NEVER write credentials.json to disk
      await expect(stat(join(freshConfig, 'credentials.json'))).rejects.toThrow();

      // Overrides existing credentials.json for same origin
      const diskToken = fakeA.issueToken({ handle: 'disk-user', name: '磁盘令牌' });
      await runCli(['login', '--token-stdin'], {
        configDir,
        stdin: diskToken.token,
      });
      const overridden = await runCli(['whoami', '--json'], {
        configDir,
        token: envToken.token,
      });
      expect(overridden.exit).toBe(0);
      expect(JSON.parse(overridden.stdout)).toMatchObject({
        user: { handle: 'env-user' },
      });

      // Malformed SCSWIKI_TOKEN -> exit 3
      const badEnv = await runCli(['whoami', '--json'], {
        configDir: freshConfig,
        token: 'scs_pat_too_short',
      });
      expect(badEnv.exit).toBe(3);
      expect(JSON.parse(badEnv.stdout)).toMatchObject({ error: { code: 'token_invalid' } });
    });

    it('redact() 与 CliError 彻底抹除 scs_pat_*** 与签名上传 URL 查询参数，非回环 HTTP API 地址拒绝（退出码 2）', async () => {
      const pat = generatePat();
      const signed =
        'https://files.scswiki.com/scs-quarantine/obj-99?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef1234';
      const scrubbed = redact(`令牌=${pat} 上传地址="${signed}"`);
      const review = 'https://scswiki.com/account/contribution?id=3f0c';
      expect(redact(review)).toBe(review); // without the id the page cannot show the draft
      expect(scrubbed).toBe(
        '令牌=scs_pat_*** 上传地址="https://files.scswiki.com/scs-quarantine/obj-99"',
      );
      expect(scrubbed).not.toContain(pat);
      expect(scrubbed).not.toContain('deadbeef1234');

      const cliErr = new CliError('upload_failed', `失败 ${pat}`, 1, { uploadUrl: signed }, pat);
      expect(cliErr.message).toBe('失败 scs_pat_***');
      expect(cliErr.details).toEqual({
        uploadUrl: 'https://files.scswiki.com/scs-quarantine/obj-99',
      });
      expect(cliErr.requestId).toBe('scs_pat_***');

      // Loopback HTTP and HTTPS are allowed; non-loopback HTTP or embedded user:pass are rejected with exit 2
      expect(apiOrigin('https://api.scswiki.com/v1')).toBe('https://api.scswiki.com');
      expect(apiOrigin('http://127.0.0.1:4321')).toBe('http://127.0.0.1:4321');
      expect(apiOrigin('http://localhost:4321')).toBe('http://localhost:4321');
      expect(apiOrigin('http://[::1]:4321')).toBe('http://[::1]:4321');

      for (const unsafeApi of [
        'http://api.scswiki.com',
        'http://192.168.1.100:3000',
        'https://user:secret@api.scswiki.com',
        'ftp://api.scswiki.com',
      ]) {
        expect(() => safeUrl(unsafeApi)).toThrowError(
          expect.objectContaining({ code: 'invalid_url', exit: 2 }),
        );
        const badRes = await runCli(['courses', '--api-url', unsafeApi, '--json']);
        expect(badRes.exit).toBe(2);
        expect(JSON.parse(badRes.stdout)).toMatchObject({ error: { code: 'invalid_url' } });
      }
    });

    it('Fake API 与本地存储 PUT 桩严格执行契约安全边界（/auth/device/* 拒收令牌，存储桩拒收 chunked、令牌与错误长度）', async () => {
      const issued = fakeA.issueToken();

      // 1. /auth/device/start & /auth/device/poll with Authorization must return 403 token_scope_forbidden and record fault
      for (const path of [ROUTES.authDeviceStart, ROUTES.authDevicePoll]) {
        const res = await fetch(fakeA.apiUrl + path, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${issued.token}`,
          },
          body: '{}',
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toMatchObject({ error: { code: 'token_scope_forbidden' } });
      }
      expect(fakeA.apiFaults).toEqual([
        `device_endpoint_received_authorization:${ROUTES.authDeviceStart}`,
        `device_endpoint_received_authorization:${ROUTES.authDevicePoll}`,
      ]);
      fakeA.clearFaults();

      // 2. Storage PUT rejects Authorization, Cookie, Transfer-Encoding: chunked, and wrong Content-Length
      const sub = fakeA.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const presignRes = await fetch(fakeA.apiUrl + ROUTES.attachments, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${issued.token}`,
        },
        body: JSON.stringify({
          submissionId: sub.id,
          fileName: 'check.pdf',
          sizeBytes: 20,
          mime: 'application/pdf',
          sha256: 'a'.repeat(64),
        }),
      });
      const presigned = createAttachmentResponseSchema.parse(await presignRes.json());

      // a) Authorization header on storage PUT -> 403
      const putWithAuth = await fetch(presigned.upload.url, {
        method: 'PUT',
        headers: {
          'content-type': 'application/pdf',
          'content-length': '20',
          Authorization: `Bearer ${issued.token}`,
        },
        body: Buffer.alloc(20, 0x41),
      });
      expect(putWithAuth.status).toBe(403);

      // b) Cookie header on storage PUT -> 400
      const putWithCookie = await fetch(presigned.upload.url, {
        method: 'PUT',
        headers: {
          'content-type': 'application/pdf',
          'content-length': '20',
          Cookie: 'scs_sid=abc',
        },
        body: Buffer.alloc(20, 0x41),
      });
      expect(putWithCookie.status).toBe(400);

      // c) Transfer-Encoding: chunked on storage PUT -> 400
      const chunkedStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          presigned.upload.url,
          {
            method: 'PUT',
            headers: {
              'content-type': 'application/pdf',
              'transfer-encoding': 'chunked',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.write(Buffer.alloc(10, 0x41));
        req.end(Buffer.alloc(10, 0x41));
      });
      expect(chunkedStatus).toBe(400);

      // d) Wrong Content-Length -> 400
      const wrongLenStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          presigned.upload.url,
          {
            method: 'PUT',
            headers: {
              'content-type': 'application/pdf',
              'content-length': '19',
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on('error', reject);
        req.end(Buffer.alloc(19, 0x41));
      });
      expect(wrongLenStatus).toBe(400);

      expect(fakeA.storageFaults).toEqual([
        'storage_put_received_authorization',
        'storage_put_received_cookie',
        'storage_put_chunked_encoding',
        'storage_content_length_mismatch:expected=20,got=19',
      ]);
      fakeA.clearFaults();
    });
  });

  describe('文件安全策略：魔数校验、UTF-8 与敏感内容拦截、上传期改动拦截与 MCP 路径围栏', () => {
    it('校验全部支持格式的魔数签名（PDF/ZIP/Office/PNG/JPEG/WebP），伪造扩展名拒绝 type_mismatch', async () => {
      const signal = new AbortController().signal;
      const validCases: Array<[string, Buffer]> = [
        ['doc.pdf', samplePdf('magic')],
        ['archive.zip', sampleZip('zip')],
        ['slides.pptx', sampleZip('pptx')],
        ['report.docx', sampleZip('docx')],
        ['sheet.xlsx', sampleZip('xlsx')],
        ['image.png', samplePng()],
        ['photo.jpg', sampleJpg()],
        ['banner.webp', sampleWebp()],
      ];
      for (const [name, content] of validCases) {
        const p = join(workDir, name);
        await writeFile(p, content);
        const opened = await openFile(p, signal);
        expect(opened.info.fileName).toBe(name);
        expect(opened.info.sizeBytes).toBe(content.length);
        await opened.handle.close();
      }

      // Forged .pdf, .zip, .png, .jpg, .webp -> type_mismatch
      const forgedCases: Array<[string, Buffer]> = [
        ['forged.pdf', Buffer.from('Not a real PDF file at all', 'utf8')],
        ['png-as.pdf', samplePng()],
        ['forged.zip', samplePdf()],
        ['forged.docx', Buffer.from('plain text masquerading as docx', 'utf8')],
        ['forged.png', sampleJpg()],
        ['forged.jpg', samplePng()],
        ['forged.webp', Buffer.from('RIFF\x08\x00\x00\x00WAVEfmt ', 'binary')],
      ];
      for (const [name, content] of forgedCases) {
        const p = join(workDir, name);
        await writeFile(p, content);
        await expect(openFile(p, signal)).rejects.toMatchObject({
          code: 'type_mismatch',
          exit: 4,
        });
      }

      // Unsupported extension & empty file
      const exePath = join(workDir, 'payload.exe');
      await writeFile(exePath, 'MZ');
      await expect(openFile(exePath, signal)).rejects.toMatchObject({
        code: 'file_type_not_allowed',
      });

      const emptyPdf = join(workDir, 'empty.pdf');
      await writeFile(emptyPdf, '');
      await expect(openFile(emptyPdf, signal)).rejects.toMatchObject({
        code: 'invalid_file',
      });
    });

    it('.md 与 .txt 严格校验 UTF-8 编码、拒绝空字节，并拦截私钥块与 scs_pat_ 等敏感令牌（sensitive_content）', async () => {
      const signal = new AbortController().signal;

      // Clean UTF-8 .md and .txt
      const cleanMd = join(workDir, 'clean.md');
      await writeFile(cleanMd, '# 操作系统笔记\n\n进程与线程调度总结。\n', 'utf8');
      const mdFile = await openFile(cleanMd, signal);
      expect(mdFile.text).toContain('进程与线程调度总结');
      await mdFile.handle.close();

      // Invalid UTF-8 bytes -> invalid_utf8
      const badUtf8 = join(workDir, 'gbk.txt');
      await writeFile(badUtf8, Buffer.from([0xff, 0xfe, 0xc3, 0x28]));
      await expect(openFile(badUtf8, signal)).rejects.toMatchObject({
        code: 'invalid_utf8',
        exit: 4,
      });

      // Embedded NUL byte -> type_mismatch
      const nulTxt = join(workDir, 'nul.txt');
      await writeFile(nulTxt, 'normal text\u0000hidden');
      await expect(openFile(nulTxt, signal)).rejects.toMatchObject({
        code: 'type_mismatch',
        exit: 4,
      });

      // Sensitive secrets -> sensitive_content
      const secretSamples: Array<[string, string]> = [
        [
          'rsa-key.md',
          '# 配置说明\n\n-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----\n',
        ],
        [
          'pkcs8-key.txt',
          '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n',
        ],
        ['scswiki-token.md', `我的测试令牌是 ${generatePat()}，请勿提交。`],
        ['github-token.txt', 'export GITHUB_TOKEN=ghp_1234567890abcdefghijklmnopqrstuvwx'],
        ['openai-key.md', 'OPENAI_API_KEY=sk-proj-abcdef1234567890'],
      ];
      for (const [name, content] of secretSamples) {
        const p = join(workDir, name);
        await writeFile(p, content, 'utf8');
        await expect(openFile(p, signal)).rejects.toMatchObject({
          code: 'sensitive_content',
          exit: 4,
        });
      }

      // MCP bodyPath 1 MiB limit vs normal 2 MiB .md upload limit
      const over1MiBMd = join(workDir, 'huge-body.md');
      const fh = await open(over1MiBMd, 'w');
      await fh.writeFile(Buffer.alloc(1024 * 1024 + 64, 0x61));
      await fh.close();
      await expect(readBody(over1MiBMd, [workDir], signal)).rejects.toMatchObject({
        code: 'file_too_large',
      });
    });

    it('停滞的上传不会无限等待：无进展时报网络错误，超过签名有效期时报 upload_expired', async () => {
      const server = createServer(() => {}); // accepts the connection and never answers
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      const api = new Api('cli', fakeA.apiUrl, new AbortController().signal, 'unused');
      const path = join(workDir, 'stalled.pdf');
      await writeFile(path, samplePdf('stalled'));
      const file = await openFile(path, api.signal);
      const upload = {
        method: 'PUT' as const,
        url: `http://127.0.0.1:${port}/scs-quarantine/1`,
        headers: { 'content-type': 'application/pdf' },
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      };
      try {
        await expect(
          putFile(api, file, upload, { totalMs: 10_000, idleMs: 100 }),
        ).rejects.toMatchObject({ code: 'network_error', exit: 6 });
        await expect(
          putFile(api, file, upload, { totalMs: 100, idleMs: 10_000 }),
        ).rejects.toMatchObject({ code: 'upload_expired', exit: 5 });
      } finally {
        await file.handle.close();
        server.closeAllConnections();
        server.close();
      }
    });

    it('上传期间文件大小或修改时间变化立即拦截（file_changed），且拒绝不安全的上传 URL 或请求头', async () => {
      const token = fakeA.issueToken().token;
      const api = new Api('cli', fakeA.apiUrl, new AbortController().signal, token);

      // 1. Unsafe upload URL / prohibited signed header checks in putFile
      const samplePath = join(workDir, 'safe-check.pdf');
      await writeFile(samplePath, samplePdf('safe-check'));
      const openedSafe = await openFile(samplePath, api.signal);
      try {
        await expect(
          putFile(api, openedSafe, {
            method: 'PUT',
            url: 'http://storage.example.com/scs-quarantine/1',
            headers: { 'content-type': 'application/pdf' },
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).rejects.toMatchObject({ code: 'unsafe_upload', exit: 1 });

        await expect(
          putFile(api, openedSafe, {
            method: 'PUT',
            url: `${fakeA.storageUrl}/scs-quarantine/1`,
            headers: { 'content-type': 'application/pdf', Authorization: 'Bearer bad' },
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).rejects.toMatchObject({ code: 'unsafe_upload', exit: 1 });
      } finally {
        await openedSafe.handle.close();
      }

      // 2. File size changes mid-upload (end-to-end via CLI submit --attach) -> exits 4 with file_changed
      const mutatingPdf = join(workDir, 'mutating-size.pdf');
      await writeFile(mutatingPdf, samplePdf('initial-content'));
      const cmMeta = join(workDir, 'mutating-cm.json');
      await writeFile(
        cmMeta,
        JSON.stringify({
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '上传期变更测试',
          description: '验证文件在流式上传中被篡改时立即中止。',
          rights: { basis: 'author', statement: '本人编写，同意公开。' },
        }),
      );

      const pausedSize = fakeA.pauseNextUpload(async () => {
        await appendFile(mutatingPdf, '\n% appended during upload\n');
      });
      const cliPromise = runCli(
        [
          'submit',
          'course_material',
          '--file',
          cmMeta,
          '--attach',
          mutatingPdf,
          '--draft',
          '--json',
        ],
        { token },
      );
      await pausedSize.started;
      pausedSize.release();
      const sizeChangedRes = await cliPromise;
      expect(sizeChangedRes.exit).toBe(4);
      expect(JSON.parse(sizeChangedRes.stdout)).toMatchObject({
        error: { code: 'file_changed' },
      });

      // 3. File mtime changes mid-upload (without changing byte length) -> throws file_changed
      const mtimePdf = join(workDir, 'mutating-mtime.pdf');
      await writeFile(mtimePdf, samplePdf('mtime-only'));
      const sub = fakeA.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const openedMtime = await openFile(mtimePdf, api.signal);
      try {
        const presigned = await api.request(ROUTES.attachments, createAttachmentResponseSchema, {
          method: 'POST',
          body: {
            submissionId: sub.id,
            fileName: openedMtime.info.fileName,
            sizeBytes: openedMtime.info.sizeBytes,
            mime: openedMtime.info.mime,
            sha256: openedMtime.info.sha256,
          },
        });
        const pausedMtime = fakeA.pauseNextUpload(async () => {
          const future = new Date(Date.now() + 10_000);
          await utimes(mtimePdf, future, future);
        });
        const putPromise = putFile(api, openedMtime, presigned.upload);
        await pausedMtime.started;
        pausedMtime.release();
        await expect(putPromise).rejects.toMatchObject({ code: 'file_changed', exit: 4 });
      } finally {
        await openedMtime.handle.close();
      }
    });

    it('MCP --allow-dir 路径围栏：拦截目录外路径、指向外部的软链接与 .hidden 隐藏路径段（path_not_allowed）', async () => {
      const allowedDir = join(workDir, 'allowed-workspace');
      const outsideDir = join(workDir, 'outside-secret');
      const hiddenDir = join(allowedDir, '.hidden');
      const nestedHiddenDir = join(allowedDir, 'docs', '.private');
      await mkdir(hiddenDir, { recursive: true });
      await mkdir(nestedHiddenDir, { recursive: true });
      await mkdir(outsideDir, { recursive: true });

      const insidePdf = join(allowedDir, 'valid.pdf');
      const outsidePdf = join(outsideDir, 'secret.pdf');
      const hiddenPdf = join(hiddenDir, 'dot-dir.pdf');
      const nestedHiddenMd = join(nestedHiddenDir, 'note.md');
      const dotFileMd = join(allowedDir, '.secret-note.md');
      const escapeSymlink = join(allowedDir, 'escape-link.pdf');
      const hiddenSymlink = join(hiddenDir, 'link-to-valid.pdf');

      await writeFile(insidePdf, samplePdf('inside'));
      await writeFile(outsidePdf, samplePdf('outside'));
      await writeFile(hiddenPdf, samplePdf('hidden-dir'));
      await writeFile(nestedHiddenMd, '# 隐藏子目录文档\n\n测试正文内容。\n');
      await writeFile(dotFileMd, '# 点开头隐藏文件\n\n测试正文内容。\n');
      await symlink(outsidePdf, escapeSymlink);
      await symlink(insidePdf, hiddenSymlink);

      const signal = new AbortController().signal;

      // Allowed file succeeds
      // The working directory may be written through a symlink outside the root
      const alias = join(workDir, 'alias');
      await symlink(allowedDir, alias);
      await (await openFile(join(alias, 'valid.pdf'), signal, [allowedDir])).handle.close();
      const okFile = await openFile(insidePdf, signal, [allowedDir]);
      await okFile.handle.close();

      // Direct outside path, symlink pointing outside, and any .hidden path segment all fail with path_not_allowed
      for (const blocked of [
        outsidePdf,
        escapeSymlink,
        hiddenPdf,
        nestedHiddenMd,
        dotFileMd,
        hiddenSymlink,
      ]) {
        await expect(openFile(blocked, signal, [allowedDir]), blocked).rejects.toMatchObject({
          code: 'path_not_allowed',
          exit: 4,
        });
      }

      // End-to-end verification over `scswiki mcp --allow-dir <allowedDir>` subprocess
      const token = fakeA.issueToken().token;
      const sub = fakeA.seedSubmission({
        payload: { type: 'course_material', courseKey: 'computer-os' },
      });
      const child = spawn(process.execPath, [binPath, 'mcp', '--allow-dir', allowedDir], {
        cwd: workDir,
        env: {
          PATH: process.env.PATH,
          HOME: workDir,
          SCSWIKI_CONFIG_DIR: configDir,
          SCSWIKI_API_URL: fakeA.apiUrl,
          SCSWIKI_TOKEN: token,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[
        Symbol.asyncIterator
      ]();
      const meta = {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      };

      try {
        let id = 1;
        for (const badPath of [escapeSymlink, hiddenPdf, outsidePdf]) {
          const reqId = id++;
          child.stdin.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: reqId,
              method: 'tools/call',
              params: {
                _meta: meta,
                name: 'scswiki_upload_attachment',
                arguments: { submissionId: sub.id, filePath: badPath },
              },
            }) + '\n',
          );
          const step = await lines.next();
          const parsed = JSON.parse(step.value!);
          expect(parsed.id).toBe(reqId);
          expect(parsed.result.isError).toBe(true);
          expect(parsed.result.structuredContent).toMatchObject({
            error: { code: 'path_not_allowed' },
          });
        }

        // Valid insidePdf succeeds through MCP
        const okId = id++;
        child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: okId,
            method: 'tools/call',
            params: {
              _meta: meta,
              name: 'scswiki_upload_attachment',
              arguments: { submissionId: sub.id, filePath: insidePdf },
            },
          }) + '\n',
        );
        const okStep = await lines.next();
        const okParsed = JSON.parse(okStep.value!);
        expect(okParsed.result.isError).toBe(false);
        expect(okParsed.result.structuredContent.state).toBe('ready');
      } finally {
        const closed = once(child, 'close');
        child.stdin.end();
        expect(((await closed) as [number | null])[0]).toBe(0);
      }

      // Default fence (no --allow-dir) when cwd === HOME: HOME itself is NOT allowed, only ~/Desktop, ~/Documents, ~/Downloads
      const fakeHome = join(workDir, 'fake-home');
      const homeDocs = join(fakeHome, 'Documents');
      await mkdir(homeDocs, { recursive: true });
      const topHomePdf = join(fakeHome, 'top-level.pdf');
      const docsPdf = join(homeDocs, 'in-documents.pdf');
      await writeFile(topHomePdf, samplePdf('home-root'));
      await writeFile(docsPdf, samplePdf('home-docs'));

      const defaultChild = spawn(process.execPath, [binPath, 'mcp'], {
        cwd: fakeHome,
        env: {
          PATH: process.env.PATH,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          SCSWIKI_CONFIG_DIR: configDir,
          SCSWIKI_API_URL: fakeA.apiUrl,
          SCSWIKI_TOKEN: token,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const defaultLines = createInterface({ input: defaultChild.stdout, crlfDelay: Infinity })[
        Symbol.asyncIterator
      ]();
      try {
        defaultChild.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              _meta: meta,
              name: 'scswiki_upload_attachment',
              arguments: { submissionId: sub.id, filePath: topHomePdf },
            },
          }) + '\n',
        );
        const r1 = JSON.parse((await defaultLines.next()).value!);
        expect(r1.result.isError).toBe(true);
        expect(r1.result.structuredContent).toMatchObject({
          error: { code: 'path_not_allowed' },
        });

        defaultChild.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              _meta: meta,
              name: 'scswiki_upload_attachment',
              arguments: { submissionId: sub.id, filePath: docsPdf },
            },
          }) + '\n',
        );
        const r2 = JSON.parse((await defaultLines.next()).value!);
        expect(r2.result.isError).toBe(false);
        expect(r2.result.structuredContent.state).toBe('ready');
      } finally {
        const closed = once(defaultChild, 'close');
        defaultChild.stdin.end();
        expect(((await closed) as [number | null])[0]).toBe(0);
      }
    });
  });
});
