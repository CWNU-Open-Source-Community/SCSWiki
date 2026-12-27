import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ROUTES,
  adminUserResponseSchema,
  approveResponseSchema,
  attachmentResponseSchema,
  catalogSearchResponseSchema,
  claimResponseSchema,
  courseMaterialPayloadSchema,
  createAttachmentResponseSchema,
  createTokenResponseSchema,
  deviceAuthorizeResponseSchema,
  deviceInspectResponseSchema,
  errorEnvelopeSchema,
  plaintextTokenSchema,
  queueResponseSchema,
  sessionResponseSchema,
  setPasswordResponseSchema,
  submissionResponseSchema,
  tokenScopes,
  uuidSchema,
  whoamiResponseSchema,
  type SubmissionDetail,
} from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app';
import { testContext, testEnv, testUser } from '../fixtures/app';
import { testDatabase } from '../fixtures/database';
import {
  contentRepo,
  installPackedCli,
  pageBody,
  pagePath,
  pdf,
  writeZip,
  zipSize,
} from './fixtures';
import { PackedCli, type Mcp } from './packed';
import { startStorage } from './storage';

type Headers = Record<string, string>;
const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
const confirm = { submit: true, confirmPrivacy: true, confirmLicense: true };
const material = (title: string, files: unknown[] = []) => ({
  type: 'course_material',
  courseKey: 'computer-os',
  category: '知识点笔记',
  title,
  description: '整理死锁、进程调度与内存管理的学习笔记。',
  files,
  rights: { basis: 'author', statement: '本人独立编写，同意按 CC BY-SA 4.0 公开。' },
});
const local = (path: string) => ({ path, title: '学习笔记 ' + path });
const linked = (attachmentId: string, name: string) => ({
  attachmentId,
  title: '学习笔记 ' + name,
});
const ref = (s: SubmissionDetail) => ({ submissionId: s.id, lockVersion: s.lockVersion });

describe('G7 · 安装后的 scswiki、API、PostgreSQL 与扫描任务', () => {
  let root: string;
  let binary: string;
  let api: string;
  let repo: Awaited<ReturnType<typeof contentRepo>>;
  let ctx: Awaited<ReturnType<typeof testContext>>;
  let db: Awaited<ReturnType<typeof testDatabase>>;
  let storage: Awaited<ReturnType<typeof startStorage>>;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let worker: ChildProcess;
  let cli: PackedCli;
  let deviceCredentials = 0;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'scswiki-g7-'));
    binary = await installPackedCli(root);
    repo = await contentRepo(root);
    db = await testDatabase();
    storage = await startStorage(root, db);
    // Use the isolated, migrated database returned by testDatabase, never its admin URL.
    const [{ name }] = await db.query<{ name: string }>('SELECT current_database() AS name');
    expect(name).toMatch(/^scs_test_[a-f0-9]{32}$/);
    const url = new URL(process.env.SCS_TEST_DATABASE_URL!);
    url.pathname = '/' + name;
    const env = testEnv({
      ...storage.env,
      SCS_DATABASE_URL: url.href,
      SCS_CONTENT_REPO_DIR: repo.cwd,
      SCS_ASSISTANT_INDEX_PATH: join(root, 'no-index.json'),
    });
    ctx = await testContext({ env, db });
    app = await buildApp(ctx);
    app.server.prependListener('request', (req) => {
      if (
        req.url?.startsWith(ROUTES.authDeviceStart.slice(0, -5)) &&
        req.headers.authorization !== undefined
      )
        deviceCredentials++;
    });
    api = await app.listen({ host: '127.0.0.1', port: 0 });

    // Run the shipped worker entry point. No imported backend internals, fake
    // scan results, Redis, production credentials, Git sync or external services.
    worker = spawn(process.execPath, ['--import', 'tsx', 'assistant-api/src/worker.ts'], {
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        HOME: root,
        ...storage.env,
        SCS_DATABASE_URL: url.href,
        SCS_WORKER_ID: 'g7',
        SCS_CSRF_SECRET: env.csrfSecret,
        SCS_OTP_PEPPER: env.otpPepper,
        SCS_PII_HMAC_KEY: env.piiHmacKey,
        SCS_SECRET_KEYS: env.secretKeys,
        SCS_ASSISTANT_INDEX_PATH: env.assistantIndexPath,
      },
    });
    await vi.waitFor(
      async () => {
        expect(worker.exitCode).toBeNull();
        expect(
          await db.query(
            "SELECT 1 FROM audit_logs WHERE action='worker.heartbeat' AND actor_label='g7'",
          ),
        ).not.toHaveLength(0);
      },
      { timeout: 20_000, interval: 200 },
    );
  });

  afterEach(async () => {
    await cli?.stop();
    expect(storage.faults).toEqual([]);
    expect(deviceCredentials).toBe(0);
    expect(worker.exitCode).toBeNull();
  });

  afterAll(async () => {
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      const closed = once(worker, 'close');
      worker.kill();
      await closed;
    }
    await app?.close();
    ctx?.storage.close?.();
    ctx?.redis.close();
    await storage?.close();
    await db?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function request<T>(
    path: string,
    headers: Headers,
    schema: { parse(input: unknown): T },
    body?: unknown,
    status = 200,
    method = body === undefined ? 'GET' : 'POST',
  ) {
    const res = await fetch(api + path, {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (res.status !== status)
      throw new Error(
        `${method} ${path}：预期 ${status}，实际 ${res.status}（${errorEnvelopeSchema.safeParse(data).data?.error.code}）`,
      );
    return schema.parse(data);
  }
  const get = (token: string, id: string) =>
    request(ROUTES.submission(id), bearer(token), submissionResponseSchema);

  async function login(headers: Headers) {
    await cli.run(['login', '--no-browser'], 0, async (userCode) => {
      const info = await request(ROUTES.authDeviceInspect, headers, deviceInspectResponseSchema, {
        userCode,
      });
      expect(info.requestedScopes).toEqual(tokenScopes);
      await request(ROUTES.authDeviceAuthorize, headers, deviceAuthorizeResponseSchema, {
        userCode,
        scopes: tokenScopes,
      });
    });
    const file = join(cli.config, 'credentials.json');
    if (process.platform !== 'win32') {
      expect((await stat(cli.config)).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
    const config = JSON.parse(await readFile(file, 'utf8'));
    const token = plaintextTokenSchema.parse(config.hosts[api].token);
    const me = await request(ROUTES.meWhoami, bearer(token), whoamiResponseSchema);
    expect(me.token).toMatchObject({
      kind: 'device',
      scopes: tokenScopes,
      id: config.hosts[api].tokenId,
    });
    return token;
  }

  // Separate contributors keep even repeated 90 MiB presigns inside the daily
  // 300 MiB / 20 upload budget. Every request still uses real token authorization.
  async function contributor() {
    const student = await testUser(ctx);
    const { token } = await request(
      ROUTES.meTokens,
      student.headers,
      createTokenResponseSchema,
      { name: '资料上传测试', scopes: tokenScopes },
      201,
    );
    cli = new PackedCli(binary, await mkdtemp(join(root, 'work-')), api, token);
    return token;
  }

  async function draft(mcp: Mcp, token: string, title: string) {
    const result = await mcp.call('scswiki_submit_contribution', { payload: material(title) });
    expect(result.status).toBe('draft');
    const detail = await get(token, uuidSchema.parse(result.submissionId));
    expect(detail.payload.courseKey).toBe('computer-os');
    return detail;
  }

  async function upload(
    mcp: Mcp,
    submissionId: string,
    filePath: string,
    replaceAttachmentId?: string,
  ) {
    const tool = 'scswiki_upload_attachment';
    let result = await mcp.call(tool, { submissionId, filePath, replaceAttachmentId });
    const id = uuidSchema.parse(result.attachmentId);
    while (result.state === 'uploading' || result.state === 'scanning') {
      result = await mcp.call(tool, { attachmentId: id });
    }
    expect(result).toMatchObject({
      state: 'ready',
      attachmentId: id,
      fileName: filePath,
      rejectCode: null,
    });
    return linked(id, filePath);
  }

  async function submitted(token: string, id: string, names: string[]) {
    const detail = await get(token, id);
    expect(detail.status).toBe('submitted');
    const { files } = courseMaterialPayloadSchema.parse(detail.payload);
    const ids = files.map((file) => file.attachmentId);
    expect(detail.attachments.map((file) => file.id).sort()).toEqual([...ids].sort());
    expect(ids.map((id) => detail.attachments.find((a) => a.id === id)?.fileName)).toEqual(names);
    expect(detail.attachments.every((a) => a.status === 'quarantined')).toBe(true);
    const verified = await db.query(
      `SELECT id FROM attachments WHERE id=ANY($1::uuid[]) AND sha256_verified_at IS NOT NULL
       AND scan_result->>'sha256Verified'='true' AND course_key='computer-os'`,
      [ids],
    );
    expect(verified).toHaveLength(ids.length);
    return detail;
  }

  async function approve(
    reviewer: Headers,
    token: string,
    detail: SubmissionDetail,
    via: 'mcp' | 'cli',
  ) {
    const { id, type } = detail;
    const queue = await request(ROUTES.adminQueue, reviewer, queueResponseSchema);
    expect(queue.items.find((row) => row.id === id)).toMatchObject({
      submittedVia: via,
      canClaim: true,
    });
    const { claim } = await request(
      ROUTES.adminSubmissionClaim(id),
      reviewer,
      claimResponseSchema,
      {},
    );
    expect(claim.isMine).toBe(true);
    const points = type === 'course_material' ? 35 : 20;
    const publicNames =
      type === 'course_material' ? { [detail.attachments[0].id]: 'os-notes' } : undefined;
    await request(
      ROUTES.adminSubmissionApprove(id),
      { ...reviewer, 'idempotency-key': randomUUID() },
      approveResponseSchema,
      {
        revisionNo: detail.currentRevisionNo,
        pointReason: type,
        points,
        publicNames,
      },
    );
    expect(await get(token, id)).toMatchObject({
      status: 'approved',
      awardedPoints: points,
      submittedVia: via,
    });
  }

  async function expectError(
    path: string,
    headers: Headers,
    status: number,
    code: string,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ) {
    const res = await fetch(api + path, {
      method,
      headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const parsed = errorEnvelopeSchema.parse(await res.json());
    expect(res.status).toBe(status);
    expect(parsed.error.code).toBe(code);
  }

  let student: Awaited<ReturnType<typeof testUser>> | undefined;
  let reviewer: Awaited<ReturnType<typeof testUser>> | undefined;
  let userCli: PackedCli | undefined;
  let userToken = '';

  async function ensureSessionCli() {
    if (!student || !reviewer || !userCli || !userToken) {
      student = await testUser(ctx);
      reviewer = await testUser(ctx, 'reviewer');
      userCli = new PackedCli(binary, await mkdtemp(join(root, 'user-')), api);
      cli = userCli;
      userToken = await login(student.headers);
    } else {
      cli = userCli;
    }
    return { student, reviewer };
  }

  it('步骤 1：设备码登录、凭据 0700/0600 权限核验与 0644 拒绝读取', async () => {
    await ensureSessionCli();
    const me = whoamiResponseSchema.parse(await cli.run(['whoami']));
    expect(me.token).toMatchObject({ kind: 'device', scopes: tokenScopes });
    expect('role' in me.user).toBe(false);

    if (process.platform !== 'win32') {
      const credentialsFile = join(cli.config, 'credentials.json');
      await chmod(credentialsFile, 0o644);
      const refused = await cli.run(['whoami'], 3);
      expect(refused).toMatchObject({ error: { code: 'unsafe_credentials' } });

      await chmod(credentialsFile, 0o600);
      const restored = whoamiResponseSchema.parse(await cli.run(['whoami']));
      expect(restored.token.id).toBe(me.token.id);
    }
    expect(deviceCredentials).toBe(0);
  });

  it('步骤 2–3：2025-11-25 与 2026-07-28 双协议期 MCP 完整投稿、扫描与审核通过', async () => {
    const { reviewer: rev } = await ensureSessionCli();
    for (const [index, era] of (['legacy', 'modern'] as const).entries()) {
      const mcp = await cli.mcp(era);
      const search = catalogSearchResponseSchema.parse(
        await mcp.call('scswiki_search', { query: '操作系统' }),
      );
      expect(
        search.items.some((item) => item.kind === 'material' && item.courseKey === 'computer-os'),
      ).toBe(true);

      const fileName = `os-${era}.pdf`;
      await writeFile(join(cli.cwd, fileName), pdf(index + 1));
      const title = `操作系统复习笔记（${era}）`;
      const created = await draft(mcp, userToken, title);
      const file = await upload(mcp, created.id, fileName);

      const revised = await mcp.call('scswiki_revise_submission', {
        ...ref(created),
        payload: material(title, [file]),
        ...confirm,
      });
      expect(revised).toMatchObject({
        submissionId: created.id,
        status: 'submitted',
        removedAttachments: [],
      });
      await mcp.close();

      const detail = await submitted(userToken, created.id, [fileName]);
      await approve(rev.headers, userToken, detail, 'mcp');
      // Without Redis the worker only looks for the promotion job every 5 seconds.
      await vi.waitFor(
        async () => {
          const promoted = await request(
            ROUTES.attachment(detail.attachments[0].id),
            bearer(userToken),
            attachmentResponseSchema,
          );
          expect(promoted.attachment.status).toBe('public');
          expect(promoted.attachment.url).toMatch(/-os-notes\.pdf$/);
        },
        { timeout: 20_000, interval: 250 },
      );
    }
  });

  it('步骤 4：CLI read -o、页面修订审核通过及源文件更新后的 base_outdated 冲突拦截', async () => {
    const { reviewer: rev } = await ensureSessionCli();
    const beforePoints = (await request(ROUTES.meWhoami, bearer(userToken), whoamiResponseSchema))
      .user.totalPoints;

    const readOut = await cli.run(['read', pagePath, '-o', 'community.md']);
    expect(await readFile(join(cli.cwd, 'community.md'), 'utf8')).toBe(pageBody);
    const expectedBase = {
      pagePath,
      baseCommit: repo.initial.commit,
      baseSha256: createHash('sha256').update(repo.initial.source).digest('hex'),
    };
    const sidecar = JSON.parse(await readFile(join(cli.cwd, 'community.md.scswiki.json'), 'utf8'));
    expect(sidecar).toEqual(expectedBase);
    expect(readOut).toMatchObject(expectedBase);

    await writeFile(
      join(cli.cwd, 'community.md'),
      pageBody +
        '\n## 选课与资料核对建议\n\n选课前建议先阅读培养方案并向学长学姐核对课程先修关系。\n',
    );
    await writeFile(
      join(cli.cwd, 'revision.json'),
      JSON.stringify({
        summary: '补充选课前核对培养方案的建议',
        reason: '帮助低年级同学在选课前核实课程先修安排。',
      }),
    );

    const subOut = await cli.run([
      'submit',
      'page_revision',
      '--file',
      'revision.json',
      '--body-file',
      'community.md',
      '--yes',
    ]);
    const revId = uuidSchema.parse(subOut.submissionId);
    expect(subOut.status).toBe('submitted');
    const detail = await get(userToken, revId);
    expect(detail).toMatchObject({ status: 'submitted', submittedVia: 'cli', pagePath });

    await approve(rev.headers, userToken, detail, 'cli');
    const afterPoints = (await request(ROUTES.meWhoami, bearer(userToken), whoamiResponseSchema))
      .user.totalPoints;
    expect(afterPoints).toBe(beforePoints + 20);

    await cli.run(['read', pagePath, '-o', 'stale.md']);
    await writeFile(
      join(cli.cwd, 'stale.md'),
      pageBody + '\n## 实验归档习惯\n\n每次实验完成后建议同步备份实验报告与核心代码。\n',
    );
    await repo.update(pageBody + '\n## 维护组同步说明\n\n本页问答已更新最新学期修订记录。\n');

    const outdated = await cli.run(
      ['submit', 'page_revision', '--file', 'revision.json', '--body-file', 'stale.md', '--yes'],
      4,
    );
    expect(outdated).toMatchObject({ error: { code: 'base_outdated' } });
  });

  it('步骤 5：令牌持有者晋升管理员后重登获新令牌，仍被 403/404 严格降权隔离', async () => {
    const { student: owner } = await ensureSessionCli();
    const email = `promoted-${randomUUID().slice(0, 8)}@example.edu.cn`;
    const password = 'Admin-Password-2026!';
    await db.query(
      `INSERT INTO user_identities (user_id, provider, provider_subject, email_normalized, email_verified_at)
       VALUES ($1, 'email', $2, $2, now())`,
      [owner.id, email],
    );
    const pwdSet = await request(
      ROUTES.authPassword,
      owner.headers,
      setPasswordResponseSchema,
      { newPassword: password },
      200,
      'PUT',
    );
    expect(pwdSet.hasPassword).toBe(true);

    const superAdmin = await testUser(ctx, 'admin');
    const promoted = await request(
      ROUTES.adminUserRole(owner.id),
      superAdmin.headers,
      adminUserResponseSchema,
      { role: 'admin', reason: '晋升为知识库管理员以验证令牌权限边界' },
      200,
      'PATCH',
    );
    expect(promoted.user).toMatchObject({ id: owner.id, role: 'admin', status: 'active' });

    const revokedToken = userToken;
    await expectError(ROUTES.meWhoami, bearer(revokedToken), 401, 'token_invalid');

    const loginRes = await fetch(api + ROUTES.authPasswordLogin, {
      method: 'POST',
      headers: { origin: ctx.env.siteOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(loginRes.status).toBe(200);
    const sessionCookie = loginRes.headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .find((entry) => entry.startsWith('__Host-scs_session='));
    expect(sessionCookie).toBeDefined();
    const session = sessionResponseSchema.parse(await loginRes.json());
    if (!session.authenticated) throw new Error('新晋管理员密码登录未返回有效会话');
    expect(session.user).toMatchObject({ id: owner.id, role: 'admin' });
    const adminHeaders: Headers = {
      origin: ctx.env.siteOrigin,
      cookie: sessionCookie!,
      'x-csrf-token': session.csrfToken,
    };

    userToken = await login(adminHeaders);
    expect(userToken).not.toBe(revokedToken);
    expect(deviceCredentials).toBe(0);

    const otherStudent = await testUser(ctx);
    const otherSub = await request(
      ROUTES.submissions,
      { ...otherStudent.headers, 'idempotency-key': randomUUID() },
      submissionResponseSchema,
      { payload: material('其他同学的操作系统草稿') },
      201,
    );
    const otherBytes = Buffer.from(pdf(99));
    const otherAtt = await request(
      ROUTES.attachments,
      { ...otherStudent.headers, 'idempotency-key': randomUUID() },
      createAttachmentResponseSchema,
      {
        submissionId: otherSub.id,
        fileName: 'foreign.pdf',
        sizeBytes: otherBytes.byteLength,
        mime: 'application/pdf',
        sha256: createHash('sha256').update(otherBytes).digest('hex'),
      },
      201,
    );

    await expectError(ROUTES.adminQueue, bearer(userToken), 403, 'token_scope_forbidden');
    await expectError(
      ROUTES.adminQueue,
      { ...adminHeaders, ...bearer(userToken) },
      403,
      'token_scope_forbidden',
    );
    await expectError(ROUTES.submission(otherSub.id), bearer(userToken), 404, 'not_found');
    await expectError(
      ROUTES.attachment(otherAtt.attachment.id),
      bearer(userToken),
      404,
      'not_found',
    );

    await request(ROUTES.adminQueue, adminHeaders, queueResponseSchema);
    expect(
      (await request(ROUTES.submission(otherSub.id), adminHeaders, submissionResponseSchema)).id,
    ).toBe(otherSub.id);
    expect(
      (
        await request(
          ROUTES.attachment(otherAtt.attachment.id),
          adminHeaders,
          attachmentResponseSchema,
        )
      ).attachment.id,
    ).toBe(otherAtt.attachment.id);
  });

  it('步骤 6a：90 MiB 过期上传在 complete 返回 410 后自动删除旧附件并重传提交', async () => {
    const token = await contributor();
    const zipName = 'expired-90m.zip';
    await writeZip(join(cli.cwd, zipName), 'A');
    expect((await stat(join(cli.cwd, zipName))).size).toBe(zipSize);
    const title = '操作系统九十兆过期重传测试';
    await writeFile(
      join(cli.cwd, 'expired-90m.json'),
      JSON.stringify(material(title, [local(zipName)])),
    );
    const putsBefore = storage.puts.length;
    storage.expireNext();

    const result = await cli.run([
      'submit',
      'course_material',
      '--file',
      'expired-90m.json',
      '--yes',
    ]);
    const subId = uuidSchema.parse(result.submissionId);
    expect(result.status).toBe('submitted');

    const attempts = storage.puts.slice(putsBefore);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ size: zipSize, mime: 'application/zip' });
    expect(attempts[1]).toMatchObject({ size: zipSize, mime: 'application/zip' });
    expect(attempts[0].id).not.toBe(attempts[1].id);
    expect(
      (await request(ROUTES.attachment(attempts[0].id), bearer(token), attachmentResponseSchema))
        .attachment.status,
    ).toBe('deleted');
    const detail = await submitted(token, subId, [zipName]);
    expect(detail.attachments).toHaveLength(1);
    expect(detail.attachments[0]).toMatchObject({ id: attempts[1].id, sizeBytes: zipSize });
  });

  it('步骤 6b：MCP 上传中途遭 SIGKILL 终止后重启自动清理孤立 pending_upload 并恢复提交', async () => {
    const token = await contributor();
    const fileName = 'interrupted.pdf';
    await writeFile(join(cli.cwd, fileName), pdf(10));
    const title = '操作系统上传中断恢复测试';

    const mcp1 = await cli.mcp();
    const created = await draft(mcp1, token, title);
    storage.stallNext();
    await mcp1.interruptUpload({ submissionId: created.id, filePath: fileName }, async () => {
      await vi.waitFor(
        () => {
          expect(storage.stalledId).toBeDefined();
        },
        { timeout: 20_000 },
      );
    });
    const orphanedId = uuidSchema.parse(storage.stalledId);
    expect((await get(token, created.id)).attachments).toEqual([
      expect.objectContaining({ id: orphanedId, fileName, status: 'pending_upload' }),
    ]);

    const mcp2 = await cli.mcp();
    const recovered = await upload(mcp2, created.id, fileName);
    expect(recovered.attachmentId).not.toBe(orphanedId);
    expect(
      (await request(ROUTES.attachment(orphanedId), bearer(token), attachmentResponseSchema))
        .attachment.status,
    ).toBe('deleted');

    const revised = await mcp2.call('scswiki_revise_submission', {
      ...ref(created),
      payload: material(title, [recovered]),
      ...confirm,
    });
    expect(revised).toMatchObject({
      submissionId: created.id,
      status: 'submitted',
      removedAttachments: [],
    });
    await mcp2.close();
    await submitted(token, created.id, [fileName]);
  });

  it('步骤 6c：无 payload 的空 files 提交与本地校验失败的替换均完好保留既有附件', async () => {
    const token = await contributor();
    const mcp = await cli.mcp();
    const title = '操作系统附件保护边界测试';
    const created = await draft(mcp, token, title);

    await writeFile(join(cli.cwd, 'good.pdf'), pdf(20));
    const good = await upload(mcp, created.id, 'good.pdf');

    const missingFiles = await mcp.call(
      'scswiki_revise_submission',
      { ...ref(created), ...confirm },
      true,
    );
    expect(missingFiles).toMatchObject({ error: { code: 'attachments_required' } });
    expect((await get(token, created.id)).attachments).toEqual([
      expect.objectContaining({
        id: good.attachmentId,
        fileName: 'good.pdf',
        status: 'quarantined',
      }),
    ]);

    await writeFile(join(cli.cwd, 'corrupt.pdf'), 'not-a-valid-pdf-header');
    const badMagic = await mcp.call(
      'scswiki_upload_attachment',
      {
        submissionId: created.id,
        filePath: 'corrupt.pdf',
        replaceAttachmentId: good.attachmentId,
      },
      true,
    );
    expect(badMagic).toMatchObject({ error: { code: 'type_mismatch' } });

    const outsideDir = await mkdtemp(join(root, 'outside-'));
    const outsidePdf = join(outsideDir, 'outside.pdf');
    await writeFile(outsidePdf, pdf(21));
    await symlink(outsidePdf, join(cli.cwd, 'escape.pdf'));
    const escaped = await mcp.call(
      'scswiki_upload_attachment',
      {
        submissionId: created.id,
        filePath: 'escape.pdf',
        replaceAttachmentId: good.attachmentId,
      },
      true,
    );
    expect(escaped).toMatchObject({ error: { code: 'path_not_allowed' } });

    await mkdir(join(cli.cwd, '.hidden'));
    await writeFile(join(cli.cwd, '.hidden/dot.pdf'), pdf(22));
    const hidden = await mcp.call(
      'scswiki_upload_attachment',
      {
        submissionId: created.id,
        filePath: '.hidden/dot.pdf',
        replaceAttachmentId: good.attachmentId,
      },
      true,
    );
    expect(hidden).toMatchObject({ error: { code: 'path_not_allowed' } });

    await writeFile(
      join(cli.cwd, 'bad-revise.json'),
      JSON.stringify(material(title, [local('corrupt.pdf')])),
    );
    const cliBad = await cli.run(['revise', created.id, '--file', 'bad-revise.json', '--yes'], 4);
    expect(['type_mismatch', 'validation_failed']).toContain(
      (cliBad.error as { code: string }).code,
    );

    const intact = await get(token, created.id);
    expect(intact.status).toBe('draft');
    expect(intact.attachments).toEqual([
      expect.objectContaining({
        id: good.attachmentId,
        fileName: 'good.pdf',
        status: 'quarantined',
      }),
    ]);

    const submittedRes = await mcp.call('scswiki_revise_submission', {
      ...ref(intact),
      payload: material(title, [good]),
      ...confirm,
    });
    expect(submittedRes).toMatchObject({ submissionId: created.id, status: 'submitted' });
    await mcp.close();
    await submitted(token, created.id, ['good.pdf']);
  });

  it('步骤 6d：修订提交时自动对账删除未列入 files 的已扫描附件', async () => {
    const token = await contributor();
    const mcp = await cli.mcp();
    const title = '操作系统双文件对账删减测试';
    const created = await draft(mcp, token, title);

    await writeFile(join(cli.cwd, 'drop.pdf'), pdf(31));
    await writeFile(join(cli.cwd, 'keep.pdf'), pdf(32));
    const dropped = await upload(mcp, created.id, 'drop.pdf');
    const kept = await upload(mcp, created.id, 'keep.pdf');
    expect((await get(token, created.id)).attachments.map((item) => item.fileName)).toEqual([
      'drop.pdf',
      'keep.pdf',
    ]);

    const revised = await mcp.call('scswiki_revise_submission', {
      ...ref(created),
      payload: material(title, [kept]),
      ...confirm,
    });
    expect(revised).toMatchObject({
      submissionId: created.id,
      status: 'submitted',
      removedAttachments: ['drop.pdf'],
    });
    await mcp.close();

    await submitted(token, created.id, ['keep.pdf']);
    expect(
      (
        await request(
          ROUTES.attachment(dropped.attachmentId),
          bearer(token),
          attachmentResponseSchema,
        )
      ).attachment.status,
    ).toBe('deleted');
  });

  it('步骤 6e：90 MiB 已扫描 ZIP 被另一 90 MiB ZIP 先删后传替换并成功提交', async () => {
    const token = await contributor();
    await writeZip(join(cli.cwd, 'zip-a.zip'), 'A');
    await writeZip(join(cli.cwd, 'zip-b.zip'), 'B');

    const mcp = await cli.mcp();
    const title = '操作系统九十兆压缩包替换测试';
    const created = await draft(mcp, token, title);
    const first = await upload(mcp, created.id, 'zip-a.zip');
    const second = await upload(mcp, created.id, 'zip-b.zip', first.attachmentId);
    expect(second.attachmentId).not.toBe(first.attachmentId);

    const revised = await mcp.call('scswiki_revise_submission', {
      ...ref(created),
      payload: material(title, [second]),
      ...confirm,
    });
    expect(revised).toMatchObject({ submissionId: created.id, status: 'submitted' });
    await mcp.close();

    const detail = await submitted(token, created.id, ['zip-b.zip']);
    expect(detail.attachments).toHaveLength(1);
    expect(detail.attachments[0]).toMatchObject({ id: second.attachmentId, sizeBytes: zipSize });
    expect(
      (
        await request(
          ROUTES.attachment(first.attachmentId),
          bearer(token),
          attachmentResponseSchema,
        )
      ).attachment.status,
    ).toBe('deleted');
  });

  it('步骤 6f：5 个已扫描附件经 MCP 与 CLI 分别先删后传替换其一并准确提交', async () => {
    // MCP 路径：5 个已扫描 PDF 经 replaceAttachmentId 替换第 3 个为第 6 个 PDF
    const mcpToken = await contributor();
    const mcp = await cli.mcp();
    const mcpTitle = '操作系统五文件替换测试（MCP）';
    const created = await draft(mcp, mcpToken, mcpTitle);
    const uploaded = [];
    for (let i = 1; i <= 5; i++) {
      const name = `m-${i}.pdf`;
      await writeFile(join(cli.cwd, name), pdf(40 + i));
      uploaded.push(await upload(mcp, created.id, name));
    }
    await writeFile(join(cli.cwd, 'm-6.pdf'), pdf(46));
    const replacedMcp = await upload(mcp, created.id, 'm-6.pdf', uploaded[2].attachmentId);
    expect(replacedMcp.attachmentId).not.toBe(uploaded[2].attachmentId);

    const mcpFiles = [uploaded[0], uploaded[1], replacedMcp, uploaded[3], uploaded[4]];
    const mcpSubmitted = await mcp.call('scswiki_revise_submission', {
      ...ref(created),
      payload: material(mcpTitle, mcpFiles),
      ...confirm,
    });
    expect(mcpSubmitted).toMatchObject({
      submissionId: created.id,
      status: 'submitted',
      removedAttachments: [],
    });
    await mcp.close();

    await submitted(mcpToken, created.id, ['m-1.pdf', 'm-2.pdf', 'm-6.pdf', 'm-4.pdf', 'm-5.pdf']);
    expect(
      (
        await request(
          ROUTES.attachment(uploaded[2].attachmentId),
          bearer(mcpToken),
          attachmentResponseSchema,
        )
      ).attachment.status,
    ).toBe('deleted');

    // CLI 路径：5 个本地 PDF 建草稿，再用 revise --file 将第 2 个换为第 6 个本地 PDF
    const cliToken = await contributor();
    const cliTitle = '操作系统五文件替换测试（CLI）';
    const names = [1, 2, 3, 4, 5].map((i) => `c-${i}.pdf`);
    for (const [i, name] of names.entries()) {
      await writeFile(join(cli.cwd, name), pdf(51 + i));
    }
    await writeFile(join(cli.cwd, 'c-6.pdf'), pdf(56));
    await writeFile(
      join(cli.cwd, 'draft-5.json'),
      JSON.stringify(material(cliTitle, names.map(local))),
    );

    const draftOut = await cli.run([
      'submit',
      'course_material',
      '--file',
      'draft-5.json',
      '--draft',
      '--yes',
    ]);
    const draftId = uuidSchema.parse(draftOut.submissionId);
    expect(draftOut.status).toBe('draft');

    const savedDraft = await get(cliToken, draftId);
    const savedFiles = courseMaterialPayloadSchema.parse(savedDraft.payload).files;
    expect(savedFiles).toHaveLength(5);
    const droppedCliId = savedFiles[1].attachmentId;

    await writeFile(
      join(cli.cwd, 'revise-5.json'),
      JSON.stringify(
        material(
          cliTitle,
          savedFiles.map((item, index) => (index === 1 ? local('c-6.pdf') : item)),
        ),
      ),
    );
    const cliSubmitted = await cli.run(['revise', draftId, '--file', 'revise-5.json', '--yes']);
    expect(cliSubmitted).toMatchObject({ submissionId: draftId, status: 'submitted' });

    await submitted(cliToken, draftId, ['c-1.pdf', 'c-6.pdf', 'c-3.pdf', 'c-4.pdf', 'c-5.pdf']);
    expect(
      (await request(ROUTES.attachment(droppedCliId), bearer(cliToken), attachmentResponseSchema))
        .attachment.status,
    ).toBe('deleted');
  });

  it('步骤 7：scswiki logout 撤销服务端令牌并清理本地凭据', async () => {
    await ensureSessionCli();
    const activeToken = userToken;
    const out = await cli.run(['logout']);
    expect(out).toEqual({ ok: true });

    const stored = JSON.parse(await readFile(join(cli.config, 'credentials.json'), 'utf8'));
    expect(stored.hosts[api]).toBeUndefined();

    await expectError(ROUTES.meWhoami, bearer(activeToken), 401, 'token_invalid');
    const whoamiAfter = await cli.run(['whoami'], 3);
    expect(whoamiAfter).toMatchObject({ error: { code: 'token_invalid' } });
  });
});
