import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROUTES, bindCodeAlphabet } from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validPayloads } from '../../shared/test/payloads';
import { terminal } from '../src/core/output';
import { buildBin } from './bin';
import {
  deferred,
  generatePat,
  samplePdf,
  sampleZip,
  startFakeApi,
  type FakeApi,
} from './fake-api';

const USER_CODE_RE = new RegExp(`[${bindCodeAlphabet}]{4}-[${bindCodeAlphabet}]{4}`);

type RunOptions = {
  apiUrl?: string;
  configDir?: string;
  cwd?: string;
  token?: string;
  stdin?: string;
  interactiveAnswers?: string[];
  tty?: boolean;
  env?: Record<string, string | undefined>;
  onStderr?: (chunk: string, fullStderr: string) => void;
};

type RunResult = {
  exit: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

describe('scswiki CLI 全子命令、退出码、重试与输出清洗测试', () => {
  let rootDir: string;
  let binPath: string;
  let shimBinDir: string;
  let browserLogFile: string;
  let forceTtyScript: string;
  let fake: FakeApi;
  let workDir: string;
  let configDir: string;

  beforeAll(async () => {
    binPath = await buildBin();
    rootDir = await mkdtemp(join(tmpdir(), 'scswiki-cli-suite-'));
    shimBinDir = join(rootDir, 'shim-bin');
    await mkdir(shimBinDir, { recursive: true });
    browserLogFile = join(rootDir, 'browser-opens.log');

    const shimScript = `#!/bin/sh\nif [ -n "$TEST_BROWSER_LOG" ]; then printf '%s\\n' "$*" >> "$TEST_BROWSER_LOG"; fi\nexit 0\n`;
    for (const cmd of ['open', 'xdg-open']) {
      const target = join(shimBinDir, cmd);
      await writeFile(target, shimScript, { mode: 0o755 });
      await chmod(target, 0o755);
    }

    forceTtyScript = join(rootDir, 'force-tty.mjs');
    await writeFile(
      forceTtyScript,
      'process.stdout.isTTY = true;\nprocess.stderr.isTTY = true;\nprocess.stdin.isTTY = true;\n',
    );
  });

  beforeEach(async () => {
    fake = await startFakeApi({ deviceIntervalSeconds: 0 });
    workDir = await mkdtemp(join(rootDir, 'work-'));
    configDir = join(workDir, 'config');
    await rm(browserLogFile, { force: true });
  });

  afterEach(async () => {
    expect(fake.faults).toEqual([]);
    await fake.close();
  });

  afterAll(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  function spawnCli(args: string[], opts: RunOptions = {}) {
    const nodeArgs = opts.tty ? ['--import', forceTtyScript, binPath, ...args] : [binPath, ...args];
    const env: NodeJS.ProcessEnv = {
      PATH: `${shimBinDir}:${process.env.PATH ?? ''}`,
      HOME: opts.cwd ?? workDir,
      SCSWIKI_CONFIG_DIR: opts.configDir ?? configDir,
      SCSWIKI_API_URL: opts.apiUrl ?? fake.apiUrl,
      TEST_BROWSER_LOG: browserLogFile,
      ...opts.env,
    };
    if (opts.token !== undefined) env.SCSWIKI_TOKEN = opts.token;
    return spawn(process.execPath, nodeArgs, {
      cwd: opts.cwd ?? workDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  async function runCli(args: string[], opts: RunOptions = {}): Promise<RunResult> {
    const child = spawnCli(args, opts);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    let answerIndex = 0;
    let promptsSeen = 0;
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
      opts.onStderr?.(chunk, stderr);
      if (opts.interactiveAnswers) {
        const matches = stderr.match(/\[y\/N\] /g)?.length ?? 0;
        while (promptsSeen < matches && answerIndex < opts.interactiveAnswers.length) {
          promptsSeen++;
          child.stdin.write(opts.interactiveAnswers[answerIndex++] + '\n');
        }
      }
    });
    if (opts.stdin !== undefined) {
      child.stdin.write(opts.stdin);
    }
    if (!opts.interactiveAnswers) {
      child.stdin.end();
    }
    const [exit, signal] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
    return { exit, signal, stdout, stderr };
  }

  async function runJson(args: string[], expectedExit = 0, opts: RunOptions = {}) {
    const res = await runCli([...args, '--json'], opts);
    expect(res.exit, `stderr=${res.stderr}\nstdout=${res.stdout}`).toBe(expectedExit);
    return { ...res, json: JSON.parse(res.stdout) as Record<string, unknown> };
  }

  it('支持 --version、--help、空命令帮助与非法参数退出码 2', async () => {
    const ver = await runCli(['--version']);
    expect(ver.exit).toBe(0);
    expect(ver.stdout.trim()).toBe('0.1.0');

    const verJson = await runJson(['-v']);
    expect(verJson.json).toEqual({ version: '0.1.0' });

    const helpRes = await runCli(['--help']);
    expect(helpRes.exit).toBe(0);
    expect(helpRes.stdout).toContain('用法：scswiki <命令>');

    const emptyRes = await runCli([]);
    expect(emptyRes.exit).toBe(0);
    expect(emptyRes.stdout).toContain('login [--read-only]');

    const unknownCmd = await runJson(['unknown-cmd'], 2);
    expect(unknownCmd.json).toMatchObject({
      error: { code: 'usage', message: expect.stringContaining('scswiki --help') },
    });
  });

  describe('login、logout 与 whoami', () => {
    it('login 设备流默认打开浏览器、支持 --no-browser 与 --read-only，且绝不向 /auth/device/* 发送令牌', async () => {
      // Seed an existing token first to prove login still never sends Authorization to /auth/device/*
      const preExisting = fake.issueToken();
      let approved = false;
      const res = await runCli(['login'], {
        token: preExisting.token,
        onStderr(_chunk, full) {
          const code = full.match(USER_CODE_RE)?.[0];
          if (code && !approved) {
            approved = true;
            fake.approveDevice(code);
          }
        },
      });
      expect(res.exit, res.stderr).toBe(0);
      expect(res.stdout).toContain('已登录。');
      expect(res.stdout).toContain('张同学（student-one）');

      if (process.platform === 'darwin' || process.platform === 'linux') {
        const opened = await readFile(browserLogFile, 'utf8');
        expect(opened).toContain('/account/device?code=');
      }

      const credPath = join(configDir, 'credentials.json');
      if (process.platform !== 'win32') {
        expect((await stat(configDir)).mode & 0o777).toBe(0o700);
        expect((await stat(credPath)).mode & 0o777).toBe(0o600);
      }
      const saved = JSON.parse(await readFile(credPath, 'utf8'));
      expect(saved.hosts[fake.apiUrl].scopes).toEqual(['contribute:read', 'contribute:write']);

      // --read-only + --no-browser
      await rm(browserLogFile, { force: true });
      let approvedRo = false;
      const ro = await runJson(['login', '--read-only', '--no-browser'], 0, {
        onStderr(_chunk, full) {
          const code = full.match(USER_CODE_RE)?.[0];
          if (code && !approvedRo) {
            approvedRo = true;
            fake.approveDevice(code);
          }
        },
      });
      expect(ro.json).toMatchObject({
        token: { scopes: ['contribute:read'], kind: 'device' },
      });
      await expect(stat(browserLogFile)).rejects.toThrow();

      // Verify /auth/device/start and /auth/device/poll had no Authorization header
      const deviceReqs = fake.requests.filter((r) => r.path.startsWith('/api/v1/auth/device/'));
      expect(deviceReqs.length).toBeGreaterThanOrEqual(4);
      expect(deviceReqs.every((r) => r.headers.authorization === undefined)).toBe(true);
    });

    it('login 收到 slow_down 自动拉长轮询间隔，被拒绝或过期退出码为 3', async () => {
      let configured = false;
      const startedAt = Date.now();
      const slow = await runCli(['login', '--no-browser'], {
        onStderr(_chunk, full) {
          const code = full.match(USER_CODE_RE)?.[0];
          if (code && !configured) {
            configured = true;
            // Initial interval is 0s; first poll returns slow_down with intervalSeconds: 1
            fake.enqueueDevicePoll(code, { status: 'slow_down', intervalSeconds: 1 });
            fake.approveDevice(code);
          }
        },
      });
      const elapsedMs = Date.now() - startedAt;
      expect(slow.exit, slow.stderr).toBe(0);
      expect(elapsedMs).toBeGreaterThanOrEqual(850);

      // Denied -> exit 3
      let deniedSet = false;
      const denied = await runJson(['login', '--no-browser'], 3, {
        onStderr(_chunk, full) {
          const code = full.match(USER_CODE_RE)?.[0];
          if (code && !deniedSet) {
            deniedSet = true;
            fake.denyDevice(code);
          }
        },
      });
      expect(denied.json).toMatchObject({ error: { code: 'device_denied' } });

      // Expired -> exit 3 (both server 'expired' status and pending timeout beyond expiresInSeconds)
      let pendingChecked = false;
      fake.setDeviceOptions({ intervalSeconds: 1, expiresInSeconds: 1 });
      const pendingExpired = await runJson(['login', '--no-browser'], 3, {
        onStderr(_chunk, full) {
          if (full.match(USER_CODE_RE)) pendingChecked = true;
        },
      });
      expect(pendingChecked).toBe(true);
      expect(pendingExpired.json).toMatchObject({ error: { code: 'device_expired' } });
      fake.setDeviceOptions({ intervalSeconds: 0, expiresInSeconds: 600 });

      let expiredSet = false;
      const expired = await runJson(['login', '--no-browser'], 3, {
        onStderr(_chunk, full) {
          const code = full.match(USER_CODE_RE)?.[0];
          if (code && !expiredSet) {
            expiredSet = true;
            fake.expireDevice(code);
          }
        },
      });
      expect(expired.json).toMatchObject({ error: { code: 'device_expired' } });
    });

    it('login 支持 --token-stdin，拒绝命令行传令牌、拒绝 TTY 直接输入及非法令牌格式', async () => {
      const issued = fake.issueToken({ name: '手动令牌' });
      const ok = await runJson(['login', '--token-stdin'], 0, {
        stdin: issued.token + '\n',
      });
      expect(ok.json).toMatchObject({
        user: { handle: 'student-one' },
        token: { id: issued.id, name: '手动令牌' },
      });

      const who = await runCli(['whoami']);
      expect(who.exit).toBe(0);
      expect(who.stdout).toContain('张同学（student-one）');
      expect(who.stdout).toContain('手动令牌');

      // Passing token as CLI positional arg or --token option is rejected with exit 2
      const argToken = generatePat();
      const badPositional = await runCli(['login', argToken]);
      expect(badPositional.exit).toBe(2);
      expect(badPositional.stderr).not.toContain(argToken);

      const badFlag = await runCli(['login', '--token', argToken]);
      expect(badFlag.exit).toBe(2);
      expect(badFlag.stderr).toContain('login --token-stdin');
      expect(badFlag.stderr).not.toContain(argToken);

      // Combining --token-stdin and --read-only -> exit 2
      const conflict = await runJson(['login', '--token-stdin', '--read-only'], 2, {
        stdin: issued.token,
      });
      expect(conflict.json).toMatchObject({ error: { code: 'usage' } });

      // --token-stdin on a TTY -> exit 2
      const ttyStdin = await runJson(['login', '--token-stdin'], 2, { tty: true });
      expect(ttyStdin.json).toMatchObject({ error: { code: 'usage' } });

      // Malformed token on stdin -> exit 3
      const malformed = await runJson(['login', '--token-stdin'], 3, {
        stdin: 'not_a_valid_pat\n',
      });
      expect(malformed.json).toMatchObject({ error: { code: 'token_invalid' } });
    });

    it('logout 支持正常撤销、401 视作已退出、网络失败仍删本机凭据并提示手动撤销且退出码 6', async () => {
      // 1. Normal logout
      const t1 = fake.issueToken();
      await runCli(['login', '--token-stdin'], { stdin: t1.token });
      const out1 = await runCli(['logout']);
      expect(out1.exit).toBe(0);
      expect(out1.stdout).toContain('已退出登录。');
      expect(fake.getToken(t1.token)?.revokedAt).not.toBeNull();
      const after1 = await runCli(['whoami']);
      expect(after1.exit).toBe(3);

      // 2. 401 on revoke (token already revoked on server) -> treated as success (exit 0) and local entry removed
      const t2 = fake.issueToken();
      await runCli(['login', '--token-stdin'], { stdin: t2.token });
      fake.getToken(t2.token)!.revokedAt = new Date().toISOString();
      fake.getToken(t2.token)!.revokedReason = 'user';
      const out2 = await runJson(['logout'], 0);
      expect(out2.json).toEqual({ ok: true });
      const cred2 = JSON.parse(await readFile(join(configDir, 'credentials.json'), 'utf8'));
      expect(cred2.hosts[fake.apiUrl]).toBeUndefined();

      // 3. Network failure on revoke -> still deletes local credential, prompts manual revoke on /account/, exits 6
      const t3 = fake.issueToken();
      await runCli(['login', '--token-stdin'], { stdin: t3.token });
      fake.enqueueFault({
        method: 'POST',
        path: ROUTES.authTokenRevoke,
        effect: { kind: 'drop_socket' },
      });
      const out3 = await runCli(['logout']);
      expect(out3.exit).toBe(6);
      expect(out3.stderr).toContain('https://scswiki.com/account/');
      expect(out3.stderr).toContain('手动撤销令牌');
      const cred3 = JSON.parse(await readFile(join(configDir, 'credentials.json'), 'utf8'));
      expect(cred3.hosts[fake.apiUrl]).toBeUndefined();

      // 4. A server error leaves the token valid, so the user has to hear about it
      const t4 = fake.issueToken();
      await runCli(['login', '--token-stdin'], { stdin: t4.token });
      fake.enqueueFault({
        method: 'POST',
        path: ROUTES.authTokenRevoke,
        effect: { kind: 'http', status: 500, code: 'internal_error' },
      });
      const out4 = await runCli(['logout']);
      expect(out4.exit).toBe(1);
      expect(out4.stderr).toContain('手动撤销令牌');

      // 5. SCSWIKI_TOKEN beside another stored token: neither may stay valid unnoticed
      const [stored, fromEnv] = [fake.issueToken(), fake.issueToken()];
      await runCli(['login', '--token-stdin'], { stdin: stored.token });
      expect((await runCli(['logout'], { token: fromEnv.token })).exit).toBe(0);
      expect(fake.getToken(stored.token)?.revokedAt).not.toBeNull();
      expect(fake.getToken(fromEnv.token)?.revokedAt).not.toBeNull();
    });

    it('损坏的 credentials.json 不阻止重新登录，权限过宽时在签发令牌前就拒绝', async () => {
      const file = join(configDir, 'credentials.json');
      await mkdir(configDir, { recursive: true, mode: 0o700 });
      await writeFile(file, '', { mode: 0o600 });
      expect((await runCli(['whoami'])).exit).toBe(3);
      const issued = fake.issueToken();
      const repaired = await runCli(['login', '--token-stdin'], { stdin: issued.token });
      expect(repaired.exit, repaired.stderr).toBe(0);
      expect((await runCli(['whoami'])).exit).toBe(0);

      if (process.platform !== 'win32') {
        await chmod(file, 0o644);
        fake.requests.length = 0;
        const refused = await runCli(['login', '--no-browser']);
        expect(refused.exit).toBe(3);
        expect(refused.stderr).toContain('chmod 600');
        expect(fake.requests).toEqual([]);
      }
    });
  });

  describe('courses、search 与 read（无需登录）', () => {
    it('courses 支持全部列表、指定 courseKey 与不存在时退出码 5', async () => {
      const list = await runCli(['courses']);
      expect(list.exit).toBe(0);
      expect(list.stdout).toContain('computer-os');
      expect(list.stdout).toContain('计算机操作系统');

      const single = await runJson(['courses', 'computer-os'], 0);
      expect(single.json).toMatchObject({
        courseKey: 'computer-os',
        categories: expect.arrayContaining([
          expect.objectContaining({
            title: '知识点笔记',
            resources: ['操作系统总复习提纲'],
          }),
        ]),
      });

      const missing = await runJson(['courses', 'no-such-course'], 5);
      expect(missing.json).toMatchObject({ error: { code: 'course_not_found' } });
    });

    it('search 支持关键词、#快捷编号、筛选参数与降级提示', async () => {
      const kw = await runCli(['search', '操作系统', '--kind', 'material', '--limit', '5']);
      expect(kw.exit).toBe(0);
      expect(kw.stdout).toContain('#M-OS');
      expect(kw.stdout).toContain('共 1 条。');

      fake.setDegradedSearch(true);
      const byCode = await runCli(['search', '#S-FAQ']);
      expect(byCode.exit).toBe(0);
      expect(byCode.stdout).toContain('/start/faq');
      expect(byCode.stdout).toContain('暂未加载全文索引');

      const invalidLimit = await runJson(['search', '操作系统', '--limit', '99'], 2);
      expect(invalidLimit.json).toMatchObject({ error: { code: 'usage' } });
    });

    it('read 支持直接输出、快捷编号解析、-o 生成 .scswiki.json、无 --force 拒绝覆盖与 --force 覆盖', async () => {
      const direct = await runCli(['read', '/start/faq']);
      expect(direct.exit).toBe(0);
      expect(direct.stdout).toContain('报到时间为 9 月 1 日');

      const viaCode = await runCli(['read', '#S-FAQ']);
      expect(viaCode.exit).toBe(0);
      expect(viaCode.stdout).toBe(direct.stdout);

      const unknownCode = await runJson(['read', '#NO-CODE'], 5);
      expect(unknownCode.json).toMatchObject({ error: { code: 'page_not_found' } });

      const outPath = join(workDir, 'faq.md');
      const sidecarPath = outPath + '.scswiki.json';
      const saved = await runCli(['read', '/start/faq', '-o', outPath]);
      expect(saved.exit).toBe(0);
      expect(await readFile(outPath, 'utf8')).toContain('报到时间为 9 月 1 日');
      const sidecar = JSON.parse(await readFile(sidecarPath, 'utf8'));
      const page = fake.getPage('/start/faq')!;
      expect(sidecar).toEqual({
        pagePath: '/start/faq',
        baseCommit: page.baseCommit,
        baseSha256: page.baseSha256,
      });

      // Refuse overwrite without --force (exit 2)
      const refused = await runJson(['read', '/start/faq', '-o', outPath], 2);
      expect(refused.json).toMatchObject({ error: { code: 'file_exists' } });

      // Overwrite with --force
      fake.setPage('/start/faq', {
        body: '# 新生常见问题\n\n报到时间调整为 9 月 2 日。\n',
      });
      const forced = await runCli(['read', '/start/faq', '-o', outPath, '--force']);
      expect(forced.exit).toBe(0);
      expect(await readFile(outPath, 'utf8')).toContain('9 月 2 日');
    });
  });

  describe('validate：5 种投稿类型、7 种写作提醒与缺少 base 拦截', () => {
    async function writeJson(name: string, data: unknown) {
      const target = join(workDir, name);
      await writeFile(target, JSON.stringify(data, null, 2));
      return target;
    }

    it('完整校验全部 5 种投稿类型（course_material / event_entry / page_revision / faq_guide / quick_fix）', async () => {
      // 1. course_material with local path
      const pdfFile = join(workDir, 'notes.pdf');
      await writeFile(pdfFile, samplePdf('validate'));
      const cmFile = await writeJson('cm.json', {
        ...validPayloads.course_material,
        sourceUrls: undefined,
        rights: { basis: 'author', statement: '本人编写并同意公开分享。' },
        note: '已完成自查',
        files: [{ path: pdfFile, title: '操作系统复习讲义' }],
      });
      const cmRes = await runJson(['validate', 'course_material', '--file', cmFile], 0);
      expect(cmRes.json).toMatchObject({ ok: true, issues: [] });

      // 2. event_entry
      const evFile = await writeJson('event.json', {
        ...validPayloads.event_entry,
        event: {
          ...validPayloads.event_entry.event,
          officialUrl: 'https://scswiki.com/contest/2027',
        },
        sourceUrls: ['https://scswiki.com/notices/contest-2027'],
      });
      const evRes = await runJson(['validate', 'event_entry', '--file', evFile], 0);
      expect(evRes.json).toMatchObject({ ok: true, issues: [] });

      // 3. page_revision via read -o + --body-file
      const mdPath = join(workDir, 'faq-edit.md');
      await runCli(['read', '/start/faq', '-o', mdPath]);
      const original = await readFile(mdPath, 'utf8');
      await writeFile(mdPath, original + '\n补充：请提前准备好校园卡照片。\n');
      const prFile = await writeJson('pr.json', {
        summary: '补充校园卡照片准备说明',
        reason: '根据最新迎新手册补充所需材料',
        sourceUrls: ['https://scswiki.com/notices/welcome-2026'],
      });
      const prRes = await runJson(
        ['validate', 'page_revision', '--file', prFile, '--body-file', mdPath],
        0,
      );
      expect(prRes.json).toMatchObject({ ok: true, issues: [] });

      // 4. faq_guide (faq & guide)
      const faqFile = await writeJson('faq.json', validPayloads.faq);
      const faqRes = await runJson(['validate', 'faq_guide', '--file', faqFile], 0);
      expect(faqRes.json).toMatchObject({ ok: true, issues: [] });

      const guideBody = join(workDir, 'guide-body.md');
      await writeFile(guideBody, validPayloads.guide.body);
      const { body: _omitted, ...guideMeta } = validPayloads.guide;
      const guideFile = await writeJson('guide.json', {
        ...guideMeta,
        sources: [{ name: '课程大纲', url: 'https://scswiki.com/syllabus/compiler' }],
      });
      const guideRes = await runJson(
        ['validate', 'faq_guide', '--file', guideFile, '--body-file', guideBody],
        0,
      );
      expect(guideRes.json).toMatchObject({ ok: true, issues: [] });

      // 5. quick_fix
      const page = fake.getPage('/start/faq')!;
      const qfFile = await writeJson('qf.json', {
        type: 'quick_fix',
        pagePath: '/start/faq',
        anchor: '报到时间',
        issue: 'outdated',
        baseCommit: page.baseCommit,
        baseSha256: page.baseSha256,
        quote: '9 月 1 日',
        replacement: '9 月 3 日',
        comment: '学院迎新通知已调整报到日期',
        referenceUrl: 'https://scswiki.com/notices/2026-date',
      });
      const qfRes = await runJson(['validate', 'quick_fix', '--file', qfFile], 0);
      expect(qfRes.json).toMatchObject({ ok: true, issues: [] });
    });

    it('完整触发全部 7 种非阻塞写作提醒，且在缺少 base 时退出码 2 并提示 scswiki read', async () => {
      // 1-5: filler_phrase, placeholder_text, official_but_unverified, source_is_homepage, plus unsourced_claim
      const warnFaq1 = join(workDir, 'warn-faq-1.json');
      await writeFile(
        warnFaq1,
        JSON.stringify({
          type: 'faq_guide',
          kind: 'faq',
          sourceType: 'official',
          sources: [{ name: '学校首页', url: 'https://scswiki.com/' }],
          target: '/faq/community',
          question: '补办学生证需要准备哪些材料',
          answer: '综上所述，TODO 具体办理窗口待核验，希望对你有帮助。请先咨询辅导员确认材料清单。',
        }),
      );
      const res1 = await runJson(['validate', 'faq_guide', '--file', warnFaq1], 0);
      const codes1 = (res1.json.warnings as Array<{ code: string }>).map((w) => w.code);
      expect(codes1).toEqual(
        expect.arrayContaining([
          'filler_phrase',
          'placeholder_text',
          'official_but_unverified',
          'source_is_homepage',
        ]),
      );

      // unsourced_claim (experience without sources and without 待核验, mentioning deadline & fee)
      const warnFaq2 = join(workDir, 'warn-faq-2.json');
      await writeFile(
        warnFaq2,
        JSON.stringify({
          type: 'faq_guide',
          kind: 'faq',
          sourceType: 'experience',
          sources: [],
          target: '/faq/community',
          question: '重修报名什么时候截止',
          answer: '按规定必须在 2027 年 9 月 15 日截止前缴费 120 元并确认学分。',
        }),
      );
      const res2 = await runJson(['validate', 'faq_guide', '--file', warnFaq2], 0);
      const codes2 = (res2.json.warnings as Array<{ code: string }>).map((w) => w.code);
      expect(codes2).toContain('unsourced_claim');

      // 6 & 7: large_rewrite & pending_update
      const updatedRoadmap = fake.setPage('/study/roadmap', { pendingUpdate: true });
      const prLarge = join(workDir, 'warn-pr.json');
      await writeFile(
        prLarge,
        JSON.stringify({
          type: 'page_revision',
          pagePath: '/study/roadmap',
          baseCommit: updatedRoadmap.baseCommit,
          baseSha256: updatedRoadmap.baseSha256,
          proposedBody: [
            '# 全新学习路线',
            '',
            '阶段 A：离散数学与逻辑基础。',
            '阶段 B：编程语言原理与类型系统。',
            '阶段 C：分布式系统与云原生实践。',
            '阶段 D：毕业设计与工程规范。',
            '阶段 E：技术写作与开源协作。',
          ].join('\n'),
          summary: '重写学习路线结构与阶段说明',
          reason: '根据新版培养方案调整课程顺序',
          sourceUrls: ['https://scswiki.com/curriculum/2026'],
        }),
      );
      const res3 = await runCli(['validate', 'page_revision', '--file', prLarge]);
      expect(res3.exit).toBe(0);
      expect(res3.stdout).toContain('提醒（large_rewrite）');
      expect(res3.stdout).toContain('提醒（pending_update）');

      // Missing base -> exit 2 and names `scswiki read`
      const noBaseFile = join(workDir, 'no-base.json');
      await writeFile(
        noBaseFile,
        JSON.stringify({
          type: 'page_revision',
          pagePath: '/start/faq',
          proposedBody: '# 新生常见问题\n\n没有读取原始版本直接提交的正文内容。',
          summary: '直接修改正文内容',
          reason: '缺少基础版本测试',
          sourceUrls: ['https://scswiki.com/notices/1'],
        }),
      );
      const missingBase = await runCli(['validate', 'page_revision', '--file', noBaseFile]);
      expect(missingBase.exit).toBe(2);
      expect(missingBase.stderr).toContain('scswiki read');
    });
  });

  describe('submit、submissions、revise 与 withdraw 全生命周期', () => {
    let token: string;

    beforeEach(() => {
      token = fake.issueToken().token;
    });

    it('submit 支持 --draft、非 TTY 无 --yes 保留草稿并退出 2、TTY 交互确认、--yes、--anonymous、--body-file 与 base_outdated', async () => {
      const faqFile = join(workDir, 'submit-faq.json');
      await writeFile(faqFile, JSON.stringify(validPayloads.faq));

      // 1. --draft
      const draftRes = await runJson(['submit', 'faq_guide', '--file', faqFile, '--draft'], 0, {
        token,
      });
      expect(draftRes.json).toMatchObject({ status: 'draft' });
      const draftId = draftRes.json.submissionId as string;
      expect(fake.getSubmission(draftId)?.status).toBe('draft');

      // 2. Non-TTY without --yes -> keeps draft, exits 2
      const noYes = await runJson(['submit', 'faq_guide', '--file', faqFile], 2, { token });
      expect(noYes.json).toMatchObject({
        error: {
          code: 'confirmation_required',
          details: { submissionId: expect.any(String) },
        },
      });
      const keptId = (noYes.json.error as { details: { submissionId: string } }).details
        .submissionId;
      expect(fake.getSubmission(keptId)?.status).toBe('draft');

      // 3. TTY interactive confirmation (`y` then `y`) + --anonymous
      const ttyOk = await runCli(['submit', 'faq_guide', '--file', faqFile, '--anonymous'], {
        token,
        tty: true,
        interactiveAnswers: ['y', 'y'],
      });
      expect(ttyOk.exit, ttyOk.stderr).toBe(0);
      expect(ttyOk.stdout).toContain('已提交人工审核');
      // Readline must not emit cursor sequences: the stderr filter would leave "[1G[0J" behind.
      expect(ttyOk.stderr).not.toMatch(/\[\d*[GJK]/);
      const closed = await runCli(['submit', 'faq_guide', '--file', faqFile], {
        token,
        tty: true,
        stdin: '',
      });
      expect(closed.exit, closed.stderr).toBe(2);

      // 4. page_revision with --body-file + --yes, then base_outdated when page changes
      const mdPath = join(workDir, 'page.md');
      await runCli(['read', '/start/faq', '-o', mdPath]);
      const orig = await readFile(mdPath, 'utf8');
      await writeFile(mdPath, orig + '\n新增报到咨询电话说明（待核验）。\n');
      const revMeta = join(workDir, 'rev-meta.json');
      await writeFile(
        revMeta,
        JSON.stringify({
          summary: '新增报到咨询说明',
          reason: '方便新生了解报到咨询方式',
          sourceUrls: ['https://scswiki.com/notices/2026'],
        }),
      );
      const prSubmit = await runJson(
        ['submit', 'page_revision', '--file', revMeta, '--body-file', mdPath, '--yes'],
        0,
        { token },
      );
      expect(prSubmit.json).toMatchObject({ status: 'submitted' });
      expect(fake.getSubmission(prSubmit.json.submissionId as string)?.submittedVia).toBe('cli');

      // Update server page -> previous sidecar is now outdated -> exit 4 base_outdated
      fake.setPage('/start/faq', {
        body: '# 新生常见问题\n\n服务器页面已被其他审核通过的修订更新。\n',
      });
      const outdated = await runJson(
        ['submit', 'page_revision', '--file', revMeta, '--body-file', mdPath, '--yes'],
        4,
        { token },
      );
      expect(outdated.json).toMatchObject({
        error: { code: 'base_outdated', message: expect.stringContaining('scswiki read') },
      });
    });

    it('submit --attach 上传课程资料，submissions 列表与 --id 查看审核意见，submittedVia 保持单调递增', async () => {
      const pdfA = join(workDir, '第一章笔记.pdf');
      await writeFile(pdfA, samplePdf('chap1'));
      const cmMeta = join(workDir, 'cm-meta.json');
      await writeFile(
        cmMeta,
        JSON.stringify({
          courseKey: 'computer-os',
          category: '知识点笔记',
          title: '操作系统第一章精讲笔记',
          description: '整理操作系统概述与系统调用核心知识点。',
          rights: { basis: 'author', statement: '本人独立整理，同意公开。' },
        }),
      );

      const created = await runJson(
        ['submit', 'course_material', '--file', cmMeta, '--attach', pdfA, '--yes'],
        0,
        { token },
      );
      const subId = created.json.submissionId as string;
      expect(created.json.status).toBe('submitted');
      expect(fake.storagePuts).toHaveLength(1);

      // Simulate reviewer requesting changes with noteToAuthor
      fake.updateSubmissionState(subId, {
        status: 'changes_requested',
        latestReview: {
          action: 'request_changes',
          noteToAuthor: '请补充系统调用用户态到内核态切换示意图。',
          createdAt: new Date().toISOString(),
        },
      });

      const listRes = await runCli(['submissions', '--status', 'changes_requested'], { token });
      expect(listRes.exit).toBe(0);
      expect(listRes.stdout).toContain(subId);

      const detailRes = await runCli(['submissions', '--id', subId], { token });
      expect(detailRes.exit).toBe(0);
      expect(detailRes.stdout).toContain('审核意见：请补充系统调用用户态到内核态切换示意图。');

      // Monotonic submittedVia: web -> cli, and mcp + cli stays mcp
      const webDraft = fake.seedSubmission({
        payload: validPayloads.faq,
        status: 'draft',
        submittedVia: 'web',
      });
      await runJson(['revise', webDraft.id, '--yes'], 0, { token });
      expect(fake.getSubmission(webDraft.id)?.submittedVia).toBe('cli');

      const mcpDraft = fake.seedSubmission({
        payload: validPayloads.faq,
        status: 'draft',
        submittedVia: 'mcp',
      });
      await runJson(['revise', mcpDraft.id, '--yes'], 0, { token });
      expect(fake.getSubmission(mcpDraft.id)?.submittedVia).toBe('mcp');
    });

    it('revise 支持附件替换（未超限先传后删 vs 满 5 个超限先删后传）、upload_expired 删旧重传与扫描 rejected 中文报错退出码 4', async () => {
      // 1. Upload expired (410 on first PUT) -> deletes expired attachment and retries once seamlessly
      const p1 = join(workDir, 'lec1.pdf');
      await writeFile(p1, samplePdf('lec1'));
      const baseJson = {
        courseKey: 'computer-os',
        category: '知识点笔记',
        title: '操作系统内存管理笔记',
        description: '分页、分段与虚拟内存核心考点笔记。',
        rights: { basis: 'author', statement: '本人编写，同意公开。' },
      };
      const meta1 = join(workDir, 'm1.json');
      await writeFile(meta1, JSON.stringify(baseJson));
      fake.enqueueUploadBehavior({ kind: 'expire_put' });

      const draft1 = await runJson(
        ['submit', 'course_material', '--file', meta1, '--attach', p1, '--draft'],
        0,
        { token },
      );
      const subId = draft1.json.submissionId as string;
      const deleteCallsAfterExpire = fake.requests.filter(
        (r) => r.method === 'DELETE' && r.path.startsWith('/api/v1/attachments/'),
      );
      expect(deleteCallsAfterExpire).toHaveLength(1);

      // Also verify upload_missing from /complete deletes broken attachment and retries once
      fake.enqueueUploadBehavior({ kind: 'missing_complete' });
      const missingRetryDraft = await runJson(
        ['submit', 'course_material', '--file', meta1, '--attach', p1, '--draft'],
        0,
        { token },
      );
      expect(missingRetryDraft.json.status).toBe('draft');
      const subAfterDraft = fake.getSubmission(subId)!;
      expect(subAfterDraft.attachments).toHaveLength(1);
      const firstAttId = subAfterDraft.attachments[0].id;

      // 2. Replace within limit (1 old + 1 new = 2 <= 5): upload-first-then-delete
      // First verify if replacement scan is rejected (exit 4 + Chinese message), old attachment stays intact!
      const p2Bad = join(workDir, 'bad.pdf');
      await writeFile(p2Bad, samplePdf('bad'));
      const replaceBadFile = join(workDir, 'replace-bad.json');
      await writeFile(
        replaceBadFile,
        JSON.stringify({
          ...baseJson,
          files: [{ path: p2Bad, title: '异常扫描文件' }],
        }),
      );
      fake.enqueueScanOutcome({ status: 'rejected', rejectCode: 'malware' });
      const rejectedRes = await runCli(
        ['revise', subId, '--file', replaceBadFile, '--draft', '--yes'],
        { token },
      );
      expect(rejectedRes.exit).toBe(4);
      expect(rejectedRes.stderr).toContain('安全扫描未通过，检测到潜在风险内容');
      expect(fake.getAttachment(firstAttId)?.status).toBe('quarantined');

      // §3.4: the full payload is stored before the scan, so a rejected file loses nothing else
      fake.enqueueScanOutcome({ status: 'rejected', rejectCode: 'malware' });
      const newRejected = await runJson(
        ['submit', 'course_material', '--file', meta1, '--attach', p2Bad, '--yes'],
        4,
        { token },
      );
      const { code, details } = newRejected.json.error as {
        code: string;
        details: { submissionId: string; reviewUrl: string; rejectCode: string };
      };
      expect(code).toBe('malware');
      expect(details.rejectCode).toBe('malware');
      expect(details.reviewUrl).toBe(
        'https://scswiki.com/account/contribution?id=' + details.submissionId,
      );
      const kept = fake.getSubmission(details.submissionId)!;
      expect(kept.status).toBe('draft');
      expect(kept.payload).toMatchObject({
        ...baseJson,
        files: [{ attachmentId: kept.attachments[0].id }],
      });

      // Clean up the rejected attachment by replacing with good file; check order: POST /attachments & complete BEFORE DELETE firstAttId
      fake.requests.length = 0;
      const p2Good = join(workDir, 'good.pdf');
      await writeFile(p2Good, samplePdf('good'));
      const replaceGoodFile = join(workDir, 'replace-good.json');
      await writeFile(
        replaceGoodFile,
        JSON.stringify({
          ...baseJson,
          files: [{ path: p2Good, title: '更新版内存管理笔记' }],
        }),
      );
      const revGood = await runJson(
        ['revise', subId, '--file', replaceGoodFile, '--draft', '--yes'],
        0,
        { token },
      );
      expect(revGood.json.removedAttachments).toContain('lec1.pdf');
      const createIdx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path === ROUTES.attachments,
      );
      const completeIdx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path.endsWith('/complete'),
      );
      const deleteOldIdx = fake.requests.findIndex(
        (r) => r.method === 'DELETE' && r.path === ROUTES.attachment(firstAttId),
      );
      expect(createIdx).toBeGreaterThanOrEqual(0);
      expect(completeIdx).toBeGreaterThan(createIdx);
      expect(deleteOldIdx).toBeGreaterThan(completeIdx);

      // 3. Exceeding 5-file limit during replacement: seed a draft with 5 quarantined attachments, replace #5 -> delete-first-then-upload
      const fiveDraft = fake.seedSubmission({
        payload: {
          ...baseJson,
          type: 'course_material',
          title: '五附件测试资料',
          files: [],
        },
        status: 'changes_requested',
      });
      const seeded5 = Array.from({ length: 5 }, (_, idx) =>
        fake.seedAttachment({
          submissionId: fiveDraft.id,
          fileName: `part-${idx + 1}.pdf`,
          sizeBytes: 256,
          status: 'quarantined',
        }),
      );
      fake.updateSubmissionState(fiveDraft.id, {});
      fake.requests.length = 0;

      const pNew5 = join(workDir, 'part-5-v2.zip');
      await writeFile(pNew5, sampleZip('part5-v2'));
      const fiveReplaceJson = join(workDir, 'five-replace.json');
      await writeFile(
        fiveReplaceJson,
        JSON.stringify({
          ...baseJson,
          title: '五附件测试资料',
          files: [
            ...seeded5.slice(0, 4).map((a, idx) => ({
              attachmentId: a.id,
              title: `分册 ${idx + 1}`,
            })),
            { path: pNew5, title: '分册 5 修订版' },
          ],
        }),
      );

      // Without --yes on non-TTY -> refuses to delete and exits 2
      const noConfirmDel = await runJson(['revise', fiveDraft.id, '--file', fiveReplaceJson], 2, {
        token,
      });
      expect(noConfirmDel.json).toMatchObject({ error: { code: 'confirmation_required' } });
      expect(fake.getAttachment(seeded5[4].id)?.status).toBe('quarantined');

      // With --yes -> deletes part-5.pdf BEFORE POST /attachments, then uploads & submits
      fake.requests.length = 0;
      const fiveOk = await runJson(
        ['revise', fiveDraft.id, '--file', fiveReplaceJson, '--yes'],
        0,
        { token },
      );
      expect(fiveOk.json).toMatchObject({
        status: 'submitted',
        removedAttachments: ['part-5.pdf'],
      });
      const del5Idx = fake.requests.findIndex(
        (r) => r.method === 'DELETE' && r.path === ROUTES.attachment(seeded5[4].id),
      );
      const create5Idx = fake.requests.findIndex(
        (r) => r.method === 'POST' && r.path === ROUTES.attachments,
      );
      expect(del5Idx).toBeGreaterThanOrEqual(0);
      expect(create5Idx).toBeGreaterThan(del5Idx);
    });

    it('withdraw 在非 TTY 无 --yes 时退出码 2，带 --yes 成功撤回', async () => {
      const sub = fake.seedSubmission({
        payload: validPayloads.faq,
        status: 'submitted',
        submittedVia: 'cli',
      });

      const noYes = await runJson(['withdraw', sub.id], 2, { token });
      expect(noYes.json).toMatchObject({ error: { code: 'confirmation_required' } });
      expect(fake.getSubmission(sub.id)?.status).toBe('submitted');

      const ok = await runCli(['withdraw', sub.id, '--yes'], { token });
      expect(ok.exit).toBe(0);
      expect(ok.stdout).toContain(`已撤回 ${sub.id}`);
      expect(fake.getSubmission(sub.id)?.status).toBe('withdrawn');
    });
  });

  describe('全部退出码（0/1/2/3/4/5/6/7/8/130）、重试逻辑与 TTY 控制字符清洗', () => {
    it('覆盖全部退出码 0、1、2、3、4、5、6、7、8、130 及 --json 错误包络', async () => {
      const rwToken = fake.issueToken().token;
      const roToken = fake.issueToken({ scopes: ['contribute:read'] }).token;

      // Exit 0
      expect((await runCli(['courses'])).exit).toBe(0);

      // Exit 1: 500 server error & malformed JSON schema response
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: { kind: 'http', status: 500, code: 'internal_error', message: '数据库异常' },
      });
      const e1 = await runJson(['courses'], 1);
      expect(e1.json).toMatchObject({
        error: { code: 'internal_error', message: '数据库异常', requestId: expect.any(String) },
      });

      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: { kind: 'raw', status: 200, contentType: 'application/json', body: '{"bad":1}' },
      });
      const e1Schema = await runJson(['courses'], 1);
      expect(e1Schema.json).toMatchObject({ error: { code: 'invalid_response' } });

      // Exit 2: usage error
      expect((await runJson(['withdraw', 'not-a-uuid', '--yes'], 2, { token: rwToken })).exit).toBe(
        2,
      );

      // Exit 3: unauthenticated / account_suspended
      const suspendedToken = fake.issueToken({
        userId: '22222222-2222-4222-8222-222222222222',
        handle: 'suspended-u',
        suspended: true,
      }).token;
      const e3 = await runJson(['whoami'], 3, { token: suspendedToken });
      expect(e3.json).toMatchObject({ error: { code: 'account_suspended' } });

      // Exit 4: 400 validation error
      const badJsonPath = join(workDir, 'bad-payload.json');
      await writeFile(badJsonPath, '{"type":"faq_guide","kind":"faq"}');
      expect((await runJson(['validate', 'faq_guide', '--file', badJsonPath], 4)).exit).toBe(4);

      // Exit 5: 404 not_found
      const e5 = await runJson(['submissions', '--id', '00000000-0000-4000-8000-000000000099'], 5, {
        token: rwToken,
      });
      expect(e5.json).toMatchObject({ error: { code: 'not_found' } });

      // Exit 6: network failure (all 3 attempts drop socket)
      for (let i = 0; i < 3; i++) {
        fake.enqueueFault({
          method: 'GET',
          path: ROUTES.catalogCourses,
          effect: { kind: 'drop_socket' },
        });
      }
      const e6 = await runJson(['courses'], 6);
      expect(e6.json).toMatchObject({ error: { code: 'network_error' } });

      // Exit 7: 429 with Retry-After > 30s
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: {
          kind: 'http',
          status: 429,
          code: 'rate_limited',
          message: '请求过于频繁。',
          headers: { 'Retry-After': '45' },
        },
      });
      const e7 = await runJson(['courses'], 7);
      expect(e7.json).toMatchObject({
        error: { code: 'rate_limited', message: expect.stringContaining('45 秒') },
      });

      // Exit 8: 403 token_scope_forbidden (read-only token attempting write)
      const sub = fake.seedSubmission({ payload: validPayloads.faq, status: 'draft' });
      const e8 = await runJson(['withdraw', sub.id, '--yes'], 8, { token: roToken });
      expect(e8.json).toMatchObject({ error: { code: 'token_scope_forbidden' } });

      // Exit 130: SIGINT while request is in flight
      const arrived = deferred<void>();
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: { kind: 'hang', onStart: () => arrived.resolve() },
      });
      const child = spawnCli(['courses']);
      await arrived.promise;
      child.kill('SIGINT');
      const [sigExit] = (await once(child, 'close')) as [number | null, NodeJS.Signals | null];
      expect(sigExit).toBe(130);
    });

    it('GET 与带同一 Idempotency-Key 的 POST 在 502/503 自动重试成功，429 Retry-After <= 30s 重试一次', async () => {
      const token = fake.issueToken().token;

      // 1. GET retries 502 -> 503 -> 200
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: { kind: 'raw', status: 502, body: '<html>Bad Gateway</html>' },
      });
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: { kind: 'http', status: 503, code: 'database_unavailable', message: '维护中' },
      });
      const getOk = await runJson(['courses'], 0);
      expect(getOk.json).toHaveProperty('items');

      // 2. POST /submissions retries 502 -> 503 -> 201 using the EXACT same Idempotency-Key
      fake.requests.length = 0;
      const faqFile = join(workDir, 'idem-faq.json');
      await writeFile(faqFile, JSON.stringify(validPayloads.faq));
      fake.enqueueFault({
        method: 'POST',
        path: ROUTES.submissions,
        effect: { kind: 'raw', status: 502, body: 'Bad Gateway' },
      });
      fake.enqueueFault({
        method: 'POST',
        path: ROUTES.submissions,
        effect: { kind: 'http', status: 503, code: 'storage_unavailable', message: '暂不可用' },
      });
      const postOk = await runJson(['submit', 'faq_guide', '--file', faqFile, '--draft'], 0, {
        token,
      });
      expect(postOk.json.status).toBe('draft');
      const postAttempts = fake.requests.filter(
        (r) => r.method === 'POST' && r.path === ROUTES.submissions,
      );
      expect(postAttempts).toHaveLength(3);
      expect(postAttempts[0].idempotencyKey).toBeDefined();
      expect(postAttempts[1].idempotencyKey).toBe(postAttempts[0].idempotencyKey);
      expect(postAttempts[2].idempotencyKey).toBe(postAttempts[0].idempotencyKey);

      // 3. 429 with Retry-After: 0 (<= 30s) retries once and succeeds
      fake.requests.length = 0;
      fake.enqueueFault({
        method: 'GET',
        path: ROUTES.catalogCourses,
        effect: {
          kind: 'http',
          status: 429,
          code: 'rate_limited',
          message: '稍后重试。',
          headers: { 'Retry-After': '0' },
        },
      });
      const rateOk = await runJson(['courses'], 0);
      expect(rateOk.json).toHaveProperty('items');
      expect(
        fake.requests.filter((r) => r.method === 'GET' && r.path === ROUTES.catalogCourses),
      ).toHaveLength(2);
    });

    it('TTY 下剥离 C0/C1 控制字符（保留 \\n 与 \\t），非 TTY 管道与文件保持原样', async () => {
      const dirty =
        '# 标题\t制表符\n正文包含\u001b[31m红色转义\u001b[0m与响铃\u0007及C1控制符\u009b32m结束\n';
      expect(terminal(dirty, true)).toBe(
        '# 标题\t制表符\n正文包含[31m红色转义[0m与响铃及C1控制符32m结束\n',
      );
      expect(terminal(dirty, false)).toBe(dirty);

      fake.setPage('/faq/community', { body: dirty });

      const piped = await runCli(['read', '/faq/community'], { tty: false });
      expect(piped.exit).toBe(0);
      expect(piped.stdout).toBe(dirty);

      const onTty = await runCli(['read', '/faq/community'], { tty: true });
      expect(onTty.exit).toBe(0);
      expect(onTty.stdout).not.toContain('\u001b');
      expect(onTty.stdout).not.toContain('\u0007');
      expect(onTty.stdout).not.toContain('\u009b');
      expect(onTty.stdout).toContain('\t制表符\n');
    });

    it('当账号已有待修改重交的退回工单时，submit 输出非阻塞原单修订提醒并保持 JSON stdout 兼容', async () => {
      const token = fake.issueToken().token;
      const returned = fake.seedSubmission({
        payload: validPayloads.faq,
        status: 'changes_requested',
        submittedVia: 'cli',
      });
      const expectedCode = `#SUB-${returned.id
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase()
        .slice(-6)}`;

      const faqFile = join(workDir, 'dup-warn-faq.json');
      await writeFile(faqFile, JSON.stringify(validPayloads.faq));

      const res = await runJson(['submit', 'faq_guide', '--file', faqFile, '--yes'], 0, { token });
      expect(res.json).toMatchObject({
        status: 'submitted',
        warnings: expect.arrayContaining([
          expect.objectContaining({
            code: 'open_changes_requested',
            message: expect.stringContaining(expectedCode),
          }),
        ]),
      });
      expect(res.stderr).toContain(expectedCode);
      expect(res.stderr).toContain(`scswiki revise ${returned.id}`);
    });
  });
});
