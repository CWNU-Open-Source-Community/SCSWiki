import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '../../../src/context';
import { deliver } from '../../../src/jobs/fanout';
import { claimJobs, holdLeases, releaseLeases, runJob } from '../../../src/jobs/runner';
import { sweep } from '../../../src/jobs/sweep';
import { seal } from '../../../src/lib/crypto-box';
import { sendWebhook } from '../../../src/lib/ssrf-guard';
import type { Storage } from '../../../src/lib/storage';
import { testContext, testEnv, testUser } from '../../fixtures/app';

vi.mock('../../../src/lib/ssrf-guard', () => ({
  assertPublicUrl: vi.fn(),
  sendWebhook: vi.fn(),
}));

type JobRow = {
  topic: string;
  status: string;
  attempts: number;
  last_error: string | null;
  locked_by: string | null;
  finished_at: Date | null;
};
const objects = new Map<string, Buffer>();
const storage: Storage = {
  head: async (key) => {
    const body = objects.get(key);
    return body ? { size: body.length, etag: '"etag"' } : null;
  },
  get: async (key) => ({ stream: Readable.from([objects.get(key)!]), etag: '"etag"' }),
  put: async () => {},
  copy: async (source, target) => void objects.set(target, objects.get(source)!),
  delete: async (key) => void objects.delete(key),
  presignPut: async () => 'https://storage.example/put',
  presignGet: async () => 'https://storage.example/get',
};

describe('background worker against the database', () => {
  let ctx: Context, author: string, reviewer: string, submission: string, repo: string;

  // The same claim, run and record steps as the worker's queue lane.
  async function drain() {
    for (const job of await claimJobs(ctx.db, ctx.env.workerId)) await runJob(ctx, job);
  }
  const jobs = (topic: string) =>
    ctx.db.query<JobRow>('SELECT * FROM outbox_jobs WHERE topic=$1 ORDER BY created_at', [topic]);
  const enqueue = (topic: string, payload: object, max = 8) =>
    ctx.db.query(
      'INSERT INTO outbox_jobs(topic,dedupe_key,payload,max_attempts) VALUES($1,$2,$3::jsonb,$4)',
      [topic, randomUUID(), JSON.stringify(payload), max],
    );
  async function upload(bytes: Buffer, status = 'uploaded') {
    const id = randomUUID(),
      key = `quarantine/2026/12/${id}/file.pdf`;
    objects.set(key, bytes);
    await ctx.db.query(
      `INSERT INTO attachments(id,uploader_user_id,original_name,extension,declared_mime,size_bytes,sha256,quarantine_key,upload_expires_at,course_key,status)
       VALUES($1,$2,'file.pdf','pdf','application/pdf',$3,$4,$5,now()-interval '2 hours','computer-os',$6::attachment_status)`,
      [id, author, bytes.length, createHash('sha256').update(bytes).digest('hex'), key, status],
    );
    await ctx.db.query(
      `INSERT INTO submission_attachments(submission_id,attachment_id,position)
       SELECT $1,$2,coalesce(max(position)+1,0) FROM submission_attachments WHERE submission_id=$1`,
      [submission, id],
    );
    return { id, key };
  }

  beforeAll(async () => {
    repo = await mkdtemp(join(tmpdir(), 'scs-worker-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    await mkdir(join(repo, 'docs/start'), { recursive: true });
    await writeFile(join(repo, 'docs/start/faq.md'), '# 常见问题\n');
    git('add', '.');
    git('-c', 'user.name=旧同学', '-c', 'user.email=old@example.com', 'commit', '-qm', 'docs: faq');
    ctx = await testContext({
      storage,
      env: testEnv({
        SCS_CONTENT_REPO_DIR: repo,
        SCS_LEGACY_CUTOFF_AT: '2099-01-01T00:00:00Z',
        SCS_WORKER_ID: 'worker-test',
        SCS_ASSISTANT_EMBEDDING_DIMENSIONS: '4',
      }),
      assistantOptions: { embeddingDimensions: 4, embed: async () => [0.5, 0.5, 0.5, 0.5] },
    });
    author = (await testUser(ctx)).id;
    reviewer = (await testUser(ctx, 'reviewer')).id;
    submission = randomUUID();
    await ctx.db.query(
      `INSERT INTO submissions(id,author_user_id,type,status,title,payload,target_key,page_path,current_revision_no,decided_by_user_id,decided_at,awarded_points)
       VALUES($1,$2,'faq_guide','approved','宿舍网络怎么办理','{}','/start/faq','/start/faq',1,$3,now(),15)`,
      [submission, author, reviewer],
    );
  });
  beforeEach(async () => {
    vi.mocked(sendWebhook).mockReset();
    await ctx.db.query('DELETE FROM outbox_jobs');
  });
  afterAll(async () => {
    ctx.redis.close();
    await ctx.db.close();
    await rm(repo, { recursive: true, force: true });
  });

  it('records a finished job once and frees its lease', async () => {
    await enqueue('attachment.delete_object', {
      attachmentId: (await upload(Buffer.from('x'))).id,
    });
    await drain();
    expect(await jobs('attachment.delete_object')).toMatchObject([
      { status: 'done', attempts: 1, locked_by: null, last_error: null },
    ]);
    expect(await claimJobs(ctx.db, 'another-worker')).toEqual([]);
  });

  it('retries a failed job later and buries it after the last attempt', async () => {
    await enqueue('attachment.scan', { attachmentId: randomUUID() }, 2);
    await drain();
    expect(await jobs('attachment.scan')).toMatchObject([
      { status: 'failed_retryable', finished_at: null, last_error: 'attachment.scan.failed' },
    ]);
    expect(await claimJobs(ctx.db, ctx.env.workerId)).toEqual([]);
    await ctx.db.query('UPDATE outbox_jobs SET next_attempt_at=now()');
    await drain();
    const [dead] = await jobs('attachment.scan');
    expect(dead).toMatchObject({ status: 'dead', attempts: 2 });
    expect(dead.finished_at).not.toBeNull();
    expect(
      await ctx.db.query("SELECT 1 FROM audit_logs WHERE action='worker.job_dead'"),
    ).toHaveLength(1);
  });

  it('quarantines a valid file, rejects a disguised one and deletes its object', async () => {
    const good = await upload(Buffer.from('%PDF-1.4\n%%EOF\n'));
    const fake = await upload(Buffer.from('MZ this is not a PDF'));
    for (const { id } of [good, fake]) await enqueue('attachment.scan', { attachmentId: id });
    await drain();
    const state = (id: string) =>
      ctx.db.query('SELECT status,reject_code FROM attachments WHERE id=$1', [id]);
    expect(await state(good.id)).toEqual([{ status: 'quarantined', reject_code: null }]);
    expect(await state(fake.id)).toEqual([{ status: 'rejected', reject_code: 'type_mismatch' }]);
    expect(
      await ctx.db.query('SELECT 1 FROM submission_attachments WHERE attachment_id=$1', [fake.id]),
    ).toEqual([]);
    await drain();
    expect(objects.has(fake.key)).toBe(false);
    expect(objects.has(good.key)).toBe(true);
  });

  it('expires abandoned uploads and can sweep twice', async () => {
    const { id, key } = await upload(Buffer.from('late'), 'pending_upload');
    await sweep(ctx);
    await sweep(ctx);
    expect(await ctx.db.query('SELECT status FROM attachments WHERE id=$1', [id])).toEqual([
      { status: 'expired' },
    ]);
    expect(await jobs('attachment.delete_object')).toHaveLength(1);
    await drain();
    expect(objects.has(key)).toBe(false);
  });

  it('imports Git history without storing an address', async () => {
    await enqueue('git_authors.refresh', {});
    await drain();
    expect(await jobs('git_authors.refresh')).toMatchObject([{ status: 'done' }]);
    const authors = await ctx.db.query('SELECT * FROM git_authors');
    expect(authors).toMatchObject([{ author_name: '旧同学', commit_count: 1 }]);
    expect(JSON.stringify(authors)).not.toContain('old@example.com');
    expect(
      await ctx.db.query("SELECT page_path FROM page_contributors WHERE source='git_history'"),
    ).toEqual([{ page_path: '/start/faq' }]);
  });

  it('embeds the chunks of an active patch', async () => {
    const patch = randomUUID();
    await ctx.db.query(
      `INSERT INTO knowledge_patches(id,submission_id,op,target_url) VALUES($1,$2,'add','/start/faq')`,
      [patch, submission],
    );
    await ctx.db.query(
      `INSERT INTO knowledge_patch_chunks(patch_id,ordinal,chunk) VALUES($1,0,'{"text":"宿舍网络"}')`,
      [patch],
    );
    await sweep(ctx);
    await drain();
    expect(await jobs('knowledge.embed')).toMatchObject([{ status: 'done' }]);
    expect(
      await ctx.db.query(
        'SELECT embedding,embedding_model FROM knowledge_patch_chunks WHERE patch_id=$1',
        [patch],
      ),
    ).toEqual([
      { embedding: [0.5, 0.5, 0.5, 0.5], embedding_model: ctx.env.assistantEmbeddingModel },
    ]);
  });

  it('retries a failed celebration webhook, then delivers it only once', async () => {
    const bot = randomUUID(),
      binding = randomUUID(),
      notification = randomUUID();
    await ctx.db.query(
      `INSERT INTO bot_clients(id,key_id,name,kind,output_mode,scopes,secret_enc,webhook_url,webhook_secret_enc,created_by_user_id)
       VALUES($1,'bk_WORKERTEST01','群机器人','onebot','standard',ARRAY['bot:read'],'x','https://bot.example/hook',$2,$3)`,
      [bot, seal(ctx.env, 'hook-secret', `bot_clients:${bot}:webhook_secret_enc`), reviewer],
    );
    await ctx.db.query(
      `INSERT INTO qq_bindings(id,user_id,bot_client_id,platform,external_id_kind,external_user_hmac,external_user_enc,external_user_masked)
       VALUES($1,$2,$3,'onebot','qq_number',$4,$5,'100***01')`,
      [
        binding,
        author,
        bot,
        'a'.repeat(64),
        seal(ctx.env, '10001', `qq_bindings:${binding}:external_user_enc`),
      ],
    );
    await ctx.db.query(
      `INSERT INTO notifications(id,user_id,kind,dedupe_key,payload) VALUES($1,$2,'submission.approved',$3,$4::jsonb)`,
      [
        notification,
        author,
        'n:' + notification,
        JSON.stringify({ submissionId: submission, title: '宿舍网络怎么办理', points: 15 }),
      ],
    );
    await enqueue('bot.fanout', { notificationId: notification });
    await drain();
    expect(await jobs('bot.fanout')).toMatchObject([{ status: 'done' }]);

    const delivery = () =>
      ctx.db.query('SELECT status,attempts,last_error FROM webhook_deliveries');
    vi.mocked(sendWebhook).mockResolvedValueOnce(false).mockResolvedValue(true);
    await deliver(ctx);
    expect(await delivery()).toEqual([
      { status: 'failed_retryable', attempts: 1, last_error: 'failed' },
    ]);
    await ctx.db.query('UPDATE webhook_deliveries SET next_attempt_at=now()');
    await deliver(ctx);
    await deliver(ctx);
    expect(await delivery()).toEqual([{ status: 'done', attempts: 2, last_error: null }]);
    expect(sendWebhook).toHaveBeenCalledTimes(2);
    expect(JSON.parse(vi.mocked(sendWebhook).mock.calls[1][2])).toMatchObject({
      type: 'submission.approved',
      data: { externalUserIds: ['10001'], points: 15 },
    });
    expect(
      await ctx.db.query(
        'SELECT bot_client_id FROM notifications WHERE id=$1 AND bot_delivered_at IS NOT NULL',
        [notification],
      ),
    ).toEqual([{ bot_client_id: bot }]);
  });

  it.each([true, false])('finishes a job that outlives its lease: renewed %s', async (renewed) => {
    const { id } = await upload(Buffer.from('%PDF-1.4\n%%EOF\n'));
    await enqueue('attachment.scan', { attachmentId: id });
    const [job] = await claimJobs(ctx.db, ctx.env.workerId);
    await ctx.db.query("UPDATE outbox_jobs SET locked_until=now()+interval '300 milliseconds'");
    const get = vi.spyOn(storage, 'get').mockImplementationOnce(async (key) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      return { stream: Readable.from([objects.get(key)!]), etag: '"etag"' };
    });
    const letGo = renewed ? holdLeases(ctx, [job], 50) : () => {};
    await runJob(ctx, job).finally(letGo);
    get.mockRestore();
    expect(await jobs('attachment.scan')).toMatchObject([
      { status: renewed ? 'done' : 'processing' },
    ]);
  });

  it('releases held leases on shutdown', async () => {
    await enqueue('attachment.scan', { attachmentId: randomUUID() });
    await claimJobs(ctx.db, ctx.env.workerId);
    await releaseLeases(ctx);
    expect(await claimJobs(ctx.db, 'another-worker')).toHaveLength(1);
  });
});
