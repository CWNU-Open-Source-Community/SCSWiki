import type { jobTopics } from '@scswiki/shared';
import type { Database } from '../db/client';
import type { Context } from '../context';

type Job = {
  id: string;
  topic: (typeof jobTopics)[number];
  payload: Record<string, string>;
  attempts: number;
  max_attempts: number;
  locked_by: string;
};
export async function claimJobs(db: Database, workerId: string) {
  // A single autocommitted statement, so external calls never hold a row lock.
  return db.query<Job>(
    `UPDATE outbox_jobs SET status='processing',locked_by=$1,locked_until=now()+interval '5 minutes',attempts=attempts+1
 WHERE id IN (SELECT id FROM outbox_jobs WHERE status IN ('pending','processing','failed_retryable') AND next_attempt_at<=now()
 AND (locked_until IS NULL OR locked_until<now()) ORDER BY next_attempt_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 5) RETURNING *`,
    [workerId],
  );
}

async function handle(ctx: Context, { topic, payload }: Job) {
  switch (topic) {
    case 'attachment.scan':
      return (await import('./scan')).scan(ctx, payload.attachmentId);
    case 'attachment.promote':
      return (await import('./promote')).promote(ctx, payload.attachmentId);
    case 'attachment.delete_object':
      return (await import('./promote')).deleteObject(ctx, payload.attachmentId);
    case 'knowledge.embed':
      return (await import('./embed')).embed(ctx, payload.patchId);
    case 'knowledge.reindex':
      return (await import('./reindex')).reindex(ctx);
    case 'git_authors.refresh':
      return (await import('./git-authors')).refreshAuthors(ctx);
    case 'bot.fanout':
      return (await import('./fanout')).fanout(ctx, payload.notificationId);
    case 'submission.ai_prereview':
      return (await import('./ai-prereview')).runAiPrereview(
        ctx,
        payload.submissionId,
        payload.revisionNo ? Number(payload.revisionNo) : undefined,
      );
    case 'bot.submission_status':
      return (await import('./qq-notify')).runSubmissionStatusNotify(
        ctx,
        payload.submissionId,
        Number(payload.revisionNo ?? 1),
        (payload.action as 'approve' | 'request_changes' | 'reject') ?? 'approve',
      );
    case 'bot.review_alert':
      return (await import('./qq-notify')).runMaintainerReviewAlert(
        ctx,
        payload.submissionId,
        Number(payload.revisionNo ?? 1),
      );
  }
}

export async function runJob(ctx: Context, job: Job) {
  let status: 'done' | 'dead' | 'failed_retryable' = 'done';
  try {
    await handle(ctx, job);
  } catch {
    status = job.attempts >= job.max_attempts ? 'dead' : 'failed_retryable';
  }
  const delay = [30, 120, 600, 3600, 21600][Math.min(4, job.attempts - 1)];
  await ctx.db.tx(async (tx) => {
    const changed = await tx.query(
      `UPDATE outbox_jobs SET status=$3::job_status,locked_by=null,locked_until=null,last_error=$4,
 next_attempt_at=now()+$5*interval '1 second',finished_at=CASE WHEN $3::job_status='failed_retryable' THEN NULL ELSE now() END
 WHERE id=$1 AND status='processing' AND locked_by=$2 AND locked_until>now() AND attempts=$6 RETURNING id`,
      [
        job.id,
        job.locked_by,
        status,
        status === 'done' ? null : job.topic + '.failed',
        delay,
        job.attempts,
      ],
    );
    if (changed.length && status === 'dead')
      await tx.query(
        `INSERT INTO audit_logs(actor_type,actor_label,action,entity_type,entity_id)
 VALUES('system',$1,'worker.job_dead','outbox_job',$2)`,
        [job.locked_by, job.id],
      );
  });
}

// A re-index may take 30 minutes and claimed jobs wait for their turn, so a 5 minute lease must be renewed.
export function holdLeases(ctx: Context, jobs: Pick<Job, 'id'>[], intervalMs = 60_000) {
  const ids = jobs.map((job) => job.id);
  const timer = setInterval(() => {
    void ctx.db
      .query(
        `UPDATE outbox_jobs SET locked_until=now()+interval '5 minutes'
 WHERE id=ANY($1::uuid[]) AND status='processing' AND locked_by=$2`,
        [ids, ctx.env.workerId],
      )
      .catch(() => {});
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

export async function releaseLeases(ctx: Context) {
  await ctx.db.tx(async (tx) => {
    for (const table of ['outbox_jobs', 'git_sync_jobs']) {
      await tx.query(`UPDATE ${table} SET locked_by=null,locked_until=null WHERE locked_by=$1`, [
        ctx.env.workerId,
      ]);
    }
  });
}
