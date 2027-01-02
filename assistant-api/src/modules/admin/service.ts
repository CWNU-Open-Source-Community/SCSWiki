import { docFileOf, gitSyncResolveRequestSchema } from '@scswiki/shared';
import type { Context } from '../../context';
import type { Resolution } from '../../db/schema';
import { fail } from '../../http/errors';
import { sha256 } from '../../lib/hmac';
import { splitPage } from '../../content/front-matter';
import { localReader } from '../../content/page-source';
import { resolveBody } from '../../content/base-state';
import { assertMarkdown } from '../../content/markdown-worker';
import { assertVisible, pageLock, prepareRebuild } from '../../knowledge/rebuild';
import { changed } from '../../knowledge/patch-store';
import { audit, syncDetail } from './repo';

type Detail = Awaited<ReturnType<typeof syncDetail>>;
async function readPage(ctx: Context, path: string) {
  if (!ctx.env.contentRepoDir) fail('not_configured');
  const source = await localReader(ctx.env.contentRepoDir).read(docFileOf(path));
  if (!source) fail('base_conflict');
  return { currentBody: splitPage(source).body, currentSha256: sha256(source) };
}
export async function detail(ctx: Context, id: string) {
  const { job, pagePath, payload, resolution } = await syncDetail(ctx.db, id);
  if (job.lastErrorCode !== 'base_conflict') return { job, conflict: null };
  const current = await readPage(ctx, pagePath);
  const proposedBody = resolution
    ? 'resolvedBody' in resolution
      ? resolution.resolvedBody
      : resolution.resolvedReplacement
    : payload.type === 'page_revision'
      ? payload.proposedBody
      : payload.type === 'quick_fix'
        ? (payload.replacement ?? '')
        : '';
  return { job, conflict: { ...current, proposedBody } };
}

async function resolve(ctx: Context, info: Detail, body: unknown): Promise<Resolution> {
  const change = gitSyncResolveRequestSchema.parse(body);
  const { pagePath, payload } = info;
  await assertVisible(ctx.db, pagePath);
  const { currentBody, currentSha256 } = await readPage(ctx, pagePath);
  const isEvent = pagePath.startsWith('/events/');
  if ('resolvedBody' in change) {
    if (payload.type !== 'page_revision') fail('invalid_state');
    if (change.againstSha256 !== currentSha256) fail('base_conflict', undefined, { currentSha256 });
    await assertMarkdown(change.resolvedBody, currentBody, isEvent);
    return { ...change, againstBody: currentBody };
  }
  if (payload.type !== 'quick_fix') fail('invalid_state');
  await assertMarkdown(change.resolvedReplacement, '', isEvent);
  const text = resolveBody(
    currentBody,
    change.resolvedQuote,
    change.resolvedReplacement,
    payload.anchor,
  );
  await assertMarkdown(text, currentBody, isEvent);
  return change;
}

export async function retrySync(
  ctx: Context,
  id: string,
  userId: string,
  requestId: string,
  body?: unknown,
) {
  const info = await syncDetail(ctx.db, id);
  const { job, pagePath } = info;
  if (job.lastErrorCode === 'taken_down') fail('taken_down');
  if (
    job.status !== 'failed_terminal' ||
    (body !== undefined && job.lastErrorCode !== 'base_conflict')
  )
    fail('invalid_state');
  const resolution = body === undefined ? null : await resolve(ctx, info, body);
  const rebuild = resolution
    ? await prepareRebuild(ctx, pagePath, {
        resolve: { submissionId: job.submissionId, resolution },
      })
    : null;
  const result = await ctx.db.tx(async (tx) => {
    if (rebuild) {
      await pageLock(tx, pagePath);
      await assertVisible(tx, pagePath);
      if (resolution && 'againstSha256' in resolution) {
        const { currentSha256 } = await readPage(ctx, pagePath);
        if (resolution.againstSha256 !== currentSha256)
          fail('base_conflict', undefined, { currentSha256 });
      }
    }
    await tx.query('SELECT id FROM submissions WHERE id=$1 FOR UPDATE', [job.submissionId]);
    const rows = await tx.query(
      `UPDATE git_sync_jobs SET status='pending',attempts=0,batch_id=null,commit_sha=null,locked_by=null,
      locked_until=null,last_error_code=null,last_error_message=null,next_attempt_at=now(),updated_at=now(),
      resolution=coalesce($2::jsonb,resolution)
      WHERE id=$1 AND status='failed_terminal' AND last_error_code IS DISTINCT FROM 'taken_down'
      AND ($2::jsonb IS NULL OR last_error_code='base_conflict') RETURNING id`,
      [id, resolution ? JSON.stringify(resolution) : null],
    );
    if (!rows.length)
      fail(
        (await syncDetail(tx, id)).job.lastErrorCode === 'taken_down'
          ? 'taken_down'
          : 'invalid_state',
      );
    await tx.query(
      "UPDATE submissions SET git_sync_status='pending',updated_at=now() WHERE id=$1",
      [job.submissionId],
    );
    if (rebuild) await rebuild(tx);
    await audit(
      tx,
      userId,
      requestId,
      rebuild ? 'git_sync.resolve' : 'git_sync.retry',
      'git_sync_job',
      id,
    );
    const current = await syncDetail(tx, id);
    if (current.job.status !== 'pending') fail('base_conflict');
    return { job: current.job };
  });
  await changed(ctx);
  return result;
}

export async function system(ctx: Context) {
  const [state] = await ctx.db.query<{
    heartbeat: Date | null;
    active: number;
    missing: number;
    due: number;
    dead: number;
  }>(`
    SELECT (SELECT max(occurred_at) FROM audit_logs WHERE action='worker.heartbeat') AS heartbeat,
      (SELECT count(*)::int FROM knowledge_patches WHERE status='active') AS active,
      (SELECT count(*)::int FROM knowledge_patch_chunks c JOIN knowledge_patches p ON p.id=c.patch_id
         WHERE p.status='active' AND c.embedding IS NULL) AS missing,
      count(*) FILTER(WHERE status IN ('pending','processing','failed_retryable') AND next_attempt_at<=now()
         AND (locked_until IS NULL OR locked_until<now()))::int AS due,
      count(*) FILTER(WHERE status='dead')::int AS dead FROM outbox_jobs`);
  return {
    redis: ctx.env.redisUrl ? (ctx.redis.available ? 'ok' : 'unavailable') : 'not_configured',
    storage: ctx.storage.status?.() ?? 'ok',
    worker: { lastHeartbeatAt: state.heartbeat },
    overlay: { activePatches: state.active, pendingEmbeddings: state.missing },
    index: {
      gitCommit: ctx.assistant.indexInfo()?.gitCommit ?? null,
      chunks: ctx.assistant.baseCount(),
    },
    outbox: { due: state.due, dead: state.dead },
    gitSync: {
      enabled: ctx.env.gitSyncEnabled,
      autoMerge: ctx.env.gitSyncAutoMerge,
      minIntervalSeconds: ctx.env.gitSyncMinIntervalSeconds,
    },
  };
}
