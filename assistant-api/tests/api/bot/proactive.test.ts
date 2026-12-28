import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ROUTES, botPushGroupsResponseSchema, botPushGroupResponseSchema } from '@scswiki/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../../src/app';
import { git } from '../../../src/content/page-source';
import { closeContext, type Context } from '../../../src/context';
import { TOKEN_ROUTES } from '../../../src/http/token';
import { seal } from '../../../src/lib/crypto-box';
import { runDailyDigest } from '../../../src/worker/digest';
import { docHistory } from '../../../src/worker/digest-git';
import { testContext, testEnv, testUser } from '../../fixtures/app';

let ctx: Context;
let app: Awaited<ReturnType<typeof buildApp>>;
let admin: Awaited<ReturnType<typeof testUser>>;
let reviewer: typeof admin;
let student: typeof admin;
let root: string;
const client = randomUUID();
const groups = Array.from({ length: 3 }, () => ({
  id: randomUUID(),
  open: randomUUID().replaceAll('-', ''),
}));
const [first, second, muted] = groups;
const sent: { url: string; body: string }[] = [];
const preset = { preset: 'mobile_app_v1', idempotencyKey: 'launch' };
const url = ROUTES.adminBotBroadcast;
let reject: string | undefined;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'scswiki-digest-'));
  await git(root, ['init', '-b', 'main']);
  ctx = await testContext({ env: testEnv({ SCS_CONTENT_REPO_DIR: root }) });
  app = await buildApp(ctx);
  admin = await testUser(ctx, 'admin');
  reviewer = await testUser(ctx, 'reviewer');
  student = await testUser(ctx);
  await ctx.db.query(
    `INSERT INTO bot_clients(id,key_id,name,kind,output_mode,scopes,secret_enc,qq_app_id,qq_app_secret_enc,created_by_user_id)
    VALUES($1,'bk_QQQQQQQQQQQQ','Test','qq_official','qq_official_safe','{bot:read}','unused',$2,$3,$4)`,
    [
      client,
      randomUUID(),
      seal(ctx.env, 'test-secret', `bot_clients:${client}:qq_app_secret_enc`),
      admin.id,
    ],
  );
  for (const group of groups)
    await ctx.db.query(
      `INSERT INTO bot_groups(id,bot_client_id,external_group_id,status) VALUES($1,$2,$3,$4)`,
      [group.id, client, group.open, group === muted ? 'muted' : 'active'],
    );
}, 30000);

beforeEach(async () => {
  sent.length = 0;
  reject = undefined;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (String(input).endsWith('/app/getAppAccessToken'))
      return Response.json({ access_token: 'token', expires_in: 7200 });
    sent.push({ url: String(input), body: String(init?.body) });
    if (reject && String(input).includes(reject))
      return Response.json({ code: 40034105 }, { status: 400 });
    return Response.json({ id: 'ok' });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await app.close();
  await closeContext(ctx);
  await rm(root, { recursive: true, force: true });
});

describe('session-only QQ push management', () => {
  it('defaults off, masks IDs, restricts reviewer edits and audits before/after', async () => {
    const list = await app.inject({
      method: 'GET',
      url: ROUTES.adminBotGroups,
      headers: reviewer.headers,
    });
    expect(list.statusCode).toBe(200);
    const { items } = botPushGroupsResponseSchema.parse(list.json());
    expect(items).toHaveLength(3);
    expect(items.every((g) => !g.proactiveEnabled)).toBe(true);
    for (const group of groups) expect(list.body).not.toContain(group.open);
    expect(items.find((g) => g.id === first.id)?.externalGroupIdMasked).toBe(
      first.open.slice(0, 8) + '...',
    );
    const patch = {
      method: 'PATCH' as const,
      url: ROUTES.adminBotGroupPush(first.id),
      headers: reviewer.headers,
      payload: { proactiveEnabled: true, displayName: '校内交流' },
    };
    for (const payload of [{ status: 'active' }, { proactiveEnabled: 'yes' }, {}])
      expect((await app.inject({ ...patch, payload })).statusCode).toBe(400);
    expect((await app.inject({ ...patch, headers: student.headers })).statusCode).toBe(403);
    expect(
      (
        await app.inject({ ...patch, headers: { ...reviewer.headers, 'x-csrf-token': 'bad' } })
      ).json().error.code,
    ).toBe('csrf_failed');
    const ok = await app.inject(patch);
    expect(botPushGroupResponseSchema.parse(ok.json()).group).toMatchObject(patch.payload);
    expect(ok.body).not.toContain(first.open);
    const [audit] = await ctx.db.query(
      `SELECT actor_user_id,"before","after" FROM audit_logs WHERE action='bot_group.update' AND entity_id=$1`,
      [first.id],
    );
    expect(audit).toMatchObject({
      actor_user_id: reviewer.id,
      before: { proactiveEnabled: false },
      after: patch.payload,
    });
    expect(
      (await app.inject({ ...patch, headers: admin.headers, payload: { proactiveEnabled: false } }))
        .statusCode,
    ).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it('rejects scoped bearer requests even with admin cookies and valid CSRF', async () => {
    for (const [method, path, pattern] of [
      ['GET', ROUTES.adminBotGroups, ROUTES.adminBotGroups],
      ['PATCH', ROUTES.adminBotGroupPush(first.id), ROUTES.adminBotGroupPush(':id')],
      ['POST', url, url],
    ] as const) {
      expect(TOKEN_ROUTES.has(method + ' ' + pattern)).toBe(false);
      const res = await app.inject({
        method,
        url: path,
        headers: { ...admin.headers, authorization: 'Bearer scs_pat_' + 'a'.repeat(43) },
      });
      expect(res.json().error.code).toBe('token_scope_forbidden');
    }
    const send = { method: 'POST' as const, url, payload: preset };
    expect((await app.inject({ ...send, headers: reviewer.headers })).statusCode).toBe(403);
    expect(
      (await app.inject({ ...send, headers: { ...admin.headers, 'x-csrf-token': 'bad' } })).json()
        .error.code,
    ).toBe('csrf_failed');
    expect(sent).toHaveLength(0);
  });

  it('claims each eligible group once across racing requests and overlapping subsets', async () => {
    await ctx.db.query('UPDATE bot_groups SET proactive_enabled=true WHERE id<>$1', [second.id]);
    const send = (payload: object) =>
      app.inject({ method: 'POST', url, headers: admin.headers, payload });
    expect((await send({ ...preset, groupIds: [] })).statusCode).toBe(400);
    const responses = await Promise.all([send(preset), send(preset)]);
    expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(responses.map((r) => r.json().sent).sort()).toEqual([0, 1]);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain(first.open);
    expect(sent[0].body).toContain('手机版 App');
    await ctx.db.query('UPDATE bot_groups SET proactive_enabled=true WHERE id=$1', [second.id]);
    expect((await send({ ...preset, groupIds: [first.id, second.id] })).json()).toEqual({
      sent: 1,
      skipped: 1,
      failed: 0,
    });
    expect(sent[1].url).toContain(second.open);
    const custom = {
      idempotencyKey: 'launch',
      title: '新版指南',
      items: ['选课须知'],
      footerNote: '欢迎查看',
    };
    expect((await send(custom)).json().error.code).toBe('idempotency_key_reused');
    expect(
      (await send({ ...custom, idempotencyKey: 'custom', groupIds: [first.id] })).json().sent,
    ).toBe(1);
    expect(sent[2].body).toContain('选课须知');
    expect(sent).toHaveLength(3);
    const audits = await ctx.db.query(
      "SELECT actor_user_id FROM audit_logs WHERE action='bot_broadcast.completed'",
    );
    expect(audits).toHaveLength(4);
    expect(audits).toContainEqual({ actor_user_id: admin.id });
    expect(
      await ctx.db.query("SELECT status,sent FROM bot_broadcasts WHERE key='manual:launch'"),
    ).toEqual([{ status: 'sent', sent: 2 }]);
  });
});

async function stage(file: string, body: string = randomUUID()) {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), body);
  await git(root, ['add', '--', file]);
}
async function commit(file: string | null, subject: string, author = 'Local') {
  if (file) await stage(file);
  await git(root, [
    '-c',
    'user.name=' + author,
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    subject,
  ]);
  return (await git(root, ['rev-parse', 'HEAD'])).trim();
}
async function approved(
  title: string,
  type = 'faq_guide',
  credit = 'public',
  author = student.id,
  sync = 'synced',
) {
  const id = randomUUID();
  await ctx.db.query(
    `INSERT INTO submissions(id,author_user_id,type,status,title,payload,target_key,page_path,credit_mode,
    current_revision_no,decided_by_user_id,decided_at,awarded_points,git_sync_status)
    VALUES ($1,$2,$3,'approved',$4,$5,'sample','/faq/sample',$6,1,$7,now(),1,$8)`,
    [
      id,
      author,
      type,
      title,
      JSON.stringify({ courseKey: 'computer-os', files: [{ title: '期末试卷' }] }),
      credit,
      reviewer.id,
      sync,
    ],
  );
  return id;
}
const tick = (utc: string) => runDailyDigest(ctx, () => new Date(utc));

describe('durable Shanghai daily knowledge digest', () => {
  beforeEach(async () => {
    await ctx.db.query('DELETE FROM bot_digest_state');
    await ctx.db.query('UPDATE bot_groups SET proactive_enabled=true');
  });

  it('baselines silently after 09:05, skips empty windows and deduplicates synced contributions and git', async () => {
    const start = await commit('docs/old.md', 'history');
    await approved('历史指南');
    await tick('2027-01-01T07:45:00Z');
    expect(
      await ctx.db.query('SELECT last_git_commit,last_checked_date::text FROM bot_digest_state'),
    ).toEqual([{ last_git_commit: start, last_checked_date: '2027-01-01' }]);
    await commit('docs/.vitepress/theme/example.ts', 'ui only');
    await tick('2027-01-02T00:59:55Z');
    expect(
      await ctx.db.query("SELECT key FROM bot_broadcasts WHERE key LIKE 'digest:2027-01-%'"),
    ).toHaveLength(0);
    await tick('2027-01-02T01:00:05Z');
    expect(
      await ctx.db.query("SELECT status,sent FROM bot_broadcasts WHERE key='digest:2027-01-02'"),
    ).toEqual([{ status: 'skipped_no_updates', sent: 0 }]);
    expect(sent).toHaveLength(0);

    const sub = await approved('操作系统资料', 'course_material');
    await approved('算法竞赛', 'event_entry', 'anonymous');
    await ctx.db.query(
      "UPDATE users SET is_profile_public=false,display_name='隐藏姓名' WHERE id=$1",
      [admin.id],
    );
    await approved('选课指南', 'faq_guide', 'public', admin.id);
    const reviewOnly = await testUser(ctx);
    await ctx.db.query(
      "UPDATE users SET handle='scswiki-admin',display_name='专职审核' WHERE id=$1",
      [reviewOnly.id],
    );
    await approved('图书馆指南', 'faq_guide', 'public', reviewOnly.id);
    await approved('尚未合并', 'faq_guide', 'public', student.id, 'pr_open');
    const sha = await commit('docs/generated.md', 'generated');
    await ctx.db.query(
      `INSERT INTO git_sync_jobs(submission_id,status,credit_trailer,commit_sha,merge_commit_sha)
      VALUES($1,'synced','test',$2,$2)`,
      [sub, sha],
    );
    await commit('docs/sync.md', 'sync', 'scswiki-sync-bot[bot]');
    await commit('docs/from-pr.md', 'material (#123)');
    await ctx.db.query(
      `INSERT INTO git_sync_batches(branch,status,pr_number,merge_commit_sha)
      VALUES('content-sync/test','merged',123,$1)`,
      ['1'.repeat(40)],
    );
    await commit('docs/trailer.md', 'from sync\n\nSCS-Submission: ' + sub);
    const head = await commit('docs/new-guide.md', 'direct');
    await tick('2027-01-02T01:15:00Z');
    await tick('2027-01-02T07:45:00Z');
    expect(sent).toHaveLength(0);
    reject = second.open;
    await Promise.all([tick('2027-01-03T01:00:01Z'), tick('2027-01-03T01:00:02Z')]);
    await tick('2027-01-03T01:59:59Z');
    expect(sent).toHaveLength(2);
    const text = JSON.parse(sent[0].body).markdown.content;
    expect(text).toContain('### ☀️ SCSWiki 知识库今日更新早报');
    expect(text).toContain('计算机操作系统 · 期末试卷（测试同学）');
    expect(text).toContain('新增赛事**：算法竞赛（待核验）');
    expect(text.match(/测试同学/g)).toHaveLength(1);
    expect(text).toContain('选课指南');
    expect(text).toContain('图书馆指南');
    expect(text).not.toContain('专职审核');
    expect(text).toContain('new-guide');
    expect(text).not.toMatch(/历史指南|尚未合并|隐藏姓名|generated|from-pr|trailer|sync/);
    expect(
      await ctx.db.query(
        "SELECT status,sent,failed,docs FROM bot_broadcasts WHERE key='digest:2027-01-03'",
      ),
    ).toEqual([
      { status: 'partial', sent: 1, failed: 1, docs: { count: 1, titles: ['new-guide'] } },
    ]);
    expect(await ctx.db.query('SELECT last_git_commit FROM bot_digest_state')).toEqual([
      { last_git_commit: head },
    ]);
    expect(
      await ctx.db.query(
        `SELECT "after" FROM audit_logs WHERE action='bot_digest.completed' AND entity_id='digest:2027-01-03'`,
      ),
    ).toEqual([{ after: { status: 'partial', sent: 1, failed: 1 } }]);
    await tick('2027-01-04T01:00:00Z');
    expect(sent).toHaveLength(2);
  });

  it('resumes pending recipients, never replays an uncertain send and expires outside the window', async () => {
    await commit('docs/initial.md', 'initial');
    await tick('2027-01-31T07:45:00Z');
    for (const date of ['2027-02-01', '2027-02-02']) {
      const key = 'digest:' + date;
      await ctx.db.query(
        `INSERT INTO bot_broadcasts(key,docs) VALUES($1,'{"count":1,"titles":["测试指南"]}')`,
        [key],
      );
      await ctx.db.query(
        `INSERT INTO bot_broadcast_deliveries(broadcast_key,group_id,status) VALUES($1,$2,'sending'),($1,$3,'pending')`,
        [key, first.id, second.id],
      );
      await ctx.db.query('UPDATE bot_digest_state SET last_checked_date=$1', [date]);
      await tick(date + (date.endsWith('01') ? 'T01:00:00Z' : 'T07:45:00Z'));
    }
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain(second.open);
    expect(
      await ctx.db.query(
        "SELECT status FROM bot_broadcasts WHERE key LIKE 'digest:2027-02-%' ORDER BY key",
      ),
    ).toEqual([{ status: 'partial' }, { status: 'expired' }]);
  });

  it('excludes UI, metadata-only app pages and removed files even in mixed commits', async () => {
    const base = await commit('docs/events/icpc.md', 'before');
    await git(root, ['rm', 'docs/events/icpc.md']);
    await commit(null, 'remove');
    await commit('docs/account/login.md', 'login');
    await commit('docs/review/index.md', 'review');
    await commit('docs/404.md', 'error page');
    await stage('docs/app.md', '---\nmeta_exempt: true\n---\nApp');
    await stage('docs/old-index.md', '---\nscsApp: true\n---\nApp');
    await commit('docs/removed.md', 'temporary');
    await git(root, ['rm', 'docs/removed.md']);
    const removed = await commit(null, 'taken down');
    expect(await docHistory(root, base, removed)).toEqual([]);
    await stage('docs/account/device.md');
    await stage('docs/study/guide.md', '---\ntitle: 新生学习指南\nstatus: active\n---\n指南正文');
    const head = await commit(null, 'mixed');
    expect(await docHistory(root, base, head)).toEqual([
      { sha: head, pr: null, title: '新生学习指南' },
    ]);
  });

  it('includes public needs-review competitions and excludes scsPrivate and archived pages', async () => {
    const base = await commit('docs/start.md', 'before');
    await stage(
      'docs/materials/computer-os.md',
      '---\ntitle: 私有资料\nstatus: active\nscsPrivate: true\n---\n内容',
    );
    await stage('docs/events/archived.md', '---\ntitle: 历史活动\nstatus: archived\n---\n内容');
    await commit(null, 'private and archived');
    await stage(
      'docs/events/icpc.md',
      '---\ntitle: 国际大学生程序设计竞赛（ICPC）\nstatus: needs-review\n---\n赛事更新',
    );
    const head = await commit(null, 'event');
    expect(await docHistory(root, base, head)).toEqual([
      { sha: head, pr: null, title: '国际大学生程序设计竞赛（ICPC）（待核验）' },
    ]);
  });

  it('rechecks the Shanghai deadline after git and before each group, preserving partial sends', async () => {
    const base = await commit('docs/base.md', 'baseline');
    await tick('2027-02-28T07:45:00Z');
    await commit('docs/late.md', 'late change');
    let started = false;
    await runDailyDigest(ctx, () => {
      const time = started ? '2027-03-01T02:00:01Z' : '2027-03-01T01:59:59Z';
      started = true;
      return new Date(time);
    });
    expect(sent).toHaveLength(0);
    expect(await ctx.db.query('SELECT last_git_commit FROM bot_digest_state')).toEqual([
      { last_git_commit: base },
    ]);
    await runDailyDigest(
      ctx,
      () => new Date(sent.length ? '2027-03-02T02:00:01Z' : '2027-03-02T01:59:59Z'),
    );
    expect(sent).toHaveLength(1);
    expect(
      await ctx.db.query("SELECT status,sent FROM bot_broadcasts WHERE key='digest:2027-03-02'"),
    ).toEqual([{ status: 'expired', sent: 1 }]);
    expect(
      await ctx.db.query(
        "SELECT status FROM bot_broadcast_deliveries WHERE broadcast_key='digest:2027-03-02' ORDER BY status",
      ),
    ).toEqual([{ status: 'sent' }, { status: 'skipped' }]);
  });
});
