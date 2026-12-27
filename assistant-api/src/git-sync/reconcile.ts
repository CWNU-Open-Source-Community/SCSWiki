import type { SubmissionType } from '@scswiki/shared';
import { audit, job as enqueueOutboxJob } from '../content/actions';
import { normalized } from '../content/page-source';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { changed, supersede } from '../knowledge/patch-store';
import {
  GitHubApiError,
  redactSecrets,
  type GitHubCheckRun,
  type GitHubClient,
} from './github-client';
import { getContextGitHubClient, type GitSyncDeps } from './planner';

const CHECK_APPEAR_TIMEOUT_MS = 10 * 60 * 1000;

type OpenBatchRow = {
  id: string;
  branch: string;
  status: 'open' | 'abandoned';
  base_sha: string | null;
  head_sha: string | null;
  pr_number: number | null;
  pr_url: string | null;
  created_at: Date;
};

type BatchJobRow = {
  id: string;
  submission_id: string;
  batch_id: string | null;
  status: string;
  isolated: boolean;
  attempts: number;
  max_attempts: number;
  last_error_code: string | null;
  locked_until: Date | null;
  submission_type: SubmissionType;
  page_path: string;
};

export type ReconcileResult =
  | { status: 'no_open_batch' | 'batch_initializing' }
  | { status: 'waiting_checks' | 'checks_missing_alert' | 'ready_to_merge'; batchId: string }
  | { status: 'merged'; batchId: string; mergeCommitSha: string }
  | {
      status:
        | 'abandoned_takedown'
        | 'pr_closed'
        | 'conflict_rebuild'
        | 'isolated_retry'
        | 'ci_failed'
        | 'ci_timeout_rebuild'
        | 'head_changed'
        | 'merge_blocked'
        | 'transient_error';
      batchId: string;
    };

function extractUuidTokens(text: string | null): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const m of text.matchAll(
    /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi,
  )) {
    found.add(m[1].toLowerCase());
  }
  return [...found];
}

async function auditAlertOnce(
  db: Sql,
  action: string,
  entityType: string,
  entityId: string,
  after?: Record<string, unknown>,
): Promise<void> {
  const existing = await db.query(
    'SELECT 1 FROM audit_logs WHERE action = $1 AND entity_type = $2 AND entity_id = $3 LIMIT 1',
    [action, entityType, entityId],
  );
  if (existing.length === 0) {
    await audit(db, null, action, entityType, entityId, after);
  }
}

async function hidePageAfterPostMergeTakedown(
  tx: Sql,
  submissionId: string,
  submissionType: SubmissionType,
  pagePath: string,
): Promise<void> {
  if (submissionType === 'course_material') {
    const patches = await tx.query<{ id: string }>(
      `UPDATE knowledge_patches
       SET status = 'revoked',
           retired_at = coalesce(retired_at, now()),
           synced_commit = null,
           version = version + 1,
           updated_at = now()
       WHERE submission_id = $1
       RETURNING id`,
      [submissionId],
    );
    for (const p of patches) {
      await tx.query('DELETE FROM knowledge_patch_chunks WHERE patch_id = $1', [p.id]);
    }
    return;
  }

  const targetUrl = normalized(pagePath);
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('page:' || $1, 0))", [targetUrl]);
  await supersede(tx, targetUrl);
  await tx.query(
    `UPDATE knowledge_patches
     SET status = 'superseded',
         retired_at = coalesce(retired_at, now()),
         version = version + 1,
         updated_at = now()
     WHERE target_url = $1 AND submission_id <> $2 AND status = 'active'`,
    [targetUrl, submissionId],
  );

  const [patch] = await tx.query<{ id: string }>(
    `INSERT INTO knowledge_patches(submission_id, op, target_url, page_source, status, synced_commit, removal_commit, retired_at)
     VALUES ($1, 'replace_page', $2, '', 'active', null, null, null)
     ON CONFLICT (submission_id) DO UPDATE
     SET op = 'replace_page',
         target_url = EXCLUDED.target_url,
         page_source = '',
         status = 'active',
         synced_commit = null,
         removal_commit = null,
         retired_at = null,
         version = knowledge_patches.version + 1,
         updated_at = now()
     RETURNING id`,
    [submissionId, targetUrl],
  );
  await tx.query('DELETE FROM knowledge_patch_chunks WHERE patch_id = $1', [patch.id]);
}

async function finalizeMergedBatch(
  ctx: Context,
  batch: OpenBatchRow,
  mergeCommitSha: string,
  knownJobIds: readonly string[],
  prSubmissionIds: readonly string[] = [],
): Promise<void> {
  const validCommit = /^[0-9a-f]{40}$/.test(mergeCommitSha);

  await ctx.db.tx(async (tx) => {
    const liveJobs = await tx.query<BatchJobRow>(
      `SELECT j.id, j.submission_id, j.batch_id, j.status, j.isolated, j.attempts, j.max_attempts,
              j.last_error_code, j.locked_until,
              s.type AS submission_type, s.page_path
       FROM git_sync_jobs j
       JOIN submissions s ON s.id = j.submission_id
       WHERE j.batch_id = $1
          OR j.id = ANY($2::uuid[])
          OR (
            j.submission_id = ANY($3::uuid[])
            AND (
              j.status IN ('pending', 'syncing', 'pr_open', 'failed_retryable')
              OR (j.status = 'failed_terminal' AND j.last_error_code = 'taken_down')
            )
          )
       ORDER BY j.submission_id ASC
       FOR UPDATE OF j, s`,
      [batch.id, knownJobIds, prSubmissionIds],
    );

    await tx.query(
      `UPDATE git_sync_batches
       SET status = 'merged', merge_commit_sha = $2, updated_at = now()
       WHERE id = $1 AND status IN ('open', 'abandoned')`,
      [batch.id, mergeCommitSha],
    );

    for (const j of liveJobs) {
      const wasTakenDown = j.status === 'failed_terminal' && j.last_error_code === 'taken_down';

      await tx.query(
        `UPDATE git_sync_jobs
         SET status = 'synced',
             batch_id = coalesce(batch_id, $3),
             merge_commit_sha = $2,
             locked_by = null,
             locked_until = null,
             last_error_code = null,
             last_error_message = null,
             updated_at = now()
         WHERE id = $1`,
        [j.id, mergeCommitSha, batch.id],
      );
      await tx.query(
        "UPDATE submissions SET git_sync_status = 'synced', updated_at = now() WHERE id = $1",
        [j.submission_id],
      );

      if (wasTakenDown) {
        await hidePageAfterPostMergeTakedown(tx, j.submission_id, j.submission_type, j.page_path);
        await audit(tx, null, 'git_sync.merged_after_takedown', 'submission', j.submission_id, {
          batchId: batch.id,
          prNumber: batch.pr_number,
          mergeCommitSha,
        });
      } else {
        if (validCommit) {
          await tx.query(
            `UPDATE knowledge_patches
             SET synced_commit = $2, version = version + 1, updated_at = now()
             WHERE submission_id = $1
               AND status IN ('active', 'superseded')
               AND page_source IS DISTINCT FROM ''`,
            [j.submission_id, mergeCommitSha],
          );
        }
        await audit(tx, null, 'git_sync.synced', 'git_sync_job', j.id, {
          batchId: batch.id,
          prNumber: batch.pr_number,
          mergeCommitSha,
        });
      }
    }

    await enqueueOutboxJob(tx, 'knowledge.reindex', { commit: mergeCommitSha });
  });

  await changed(ctx);
}

async function abandonBatchForTakedown(
  ctx: Context,
  github: GitHubClient,
  batch: OpenBatchRow,
  closeOpenPr: boolean,
  reason: 'taken_down' | 'base_conflict' = 'taken_down',
): Promise<void> {
  if (closeOpenPr && batch.pr_number !== null) {
    await github.closePull(batch.pr_number).catch(() => {});
  }
  await github.deleteRef(`heads/${batch.branch}`).catch(() => {});

  await ctx.db.tx(async (tx) => {
    await tx.query(
      "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
      [batch.id],
    );
    const siblings = await tx.query<{ id: string; submission_id: string }>(
      `UPDATE git_sync_jobs
       SET status = 'pending',
           batch_id = null,
           commit_sha = null,
           locked_by = null,
           locked_until = null,
           next_attempt_at = now(),
           updated_at = now()
       WHERE batch_id = $1
         AND status <> 'failed_terminal'
         AND last_error_code IS DISTINCT FROM 'taken_down'
       RETURNING id, submission_id`,
      [batch.id],
    );
    for (const s of siblings) {
      await tx.query(
        "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
        [s.submission_id],
      );
      await audit(tx, null, 'git_sync.reset_after_takedown', 'git_sync_job', s.id, {
        abandonedBatchId: batch.id,
        reason,
      });
    }
    await tx.query(
      `UPDATE git_sync_jobs
       SET locked_by = null, locked_until = null, updated_at = now()
       WHERE batch_id = $1 AND (locked_by IS NOT NULL OR locked_until IS NOT NULL)`,
      [batch.id],
    );
    await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
      reason,
    });
  });
}

function isFailedConclusion(conclusion: GitHubCheckRun['conclusion']): boolean {
  return (
    conclusion === 'failure' || conclusion === 'action_required' || conclusion === 'startup_failure'
  );
}

function isTimedOutOrCancelled(conclusion: GitHubCheckRun['conclusion']): boolean {
  return conclusion === 'timed_out' || conclusion === 'cancelled';
}

function isInvalidatedJob(job: { status: string; last_error_code: string | null }): boolean {
  return (
    job.last_error_code === 'taken_down' ||
    (job.status === 'failed_terminal' && job.last_error_code === 'base_conflict') ||
    job.status === 'failed_terminal'
  );
}

export async function reconcileOpenBatch(
  ctx: Context,
  deps: GitSyncDeps = {},
): Promise<ReconcileResult> {
  const [batch] = await ctx.db.query<OpenBatchRow>(
    `SELECT b.id, b.branch, b.status, b.base_sha, b.head_sha, b.pr_number, b.pr_url, b.created_at
     FROM git_sync_batches b
     WHERE b.status = 'open'
        OR (
          b.status = 'abandoned'
          AND b.pr_number IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM audit_logs a
            WHERE a.entity_type = 'git_sync_batch'
              AND a.entity_id = b.id::text
              AND a.action = 'git_sync.batch_abandoned'
          )
        )
     ORDER BY (b.status = 'open') ASC, b.created_at ASC
     LIMIT 1`,
  );
  if (!batch) {
    return { status: 'no_open_batch' };
  }

  const batchJobs = await ctx.db.query<BatchJobRow>(
    `SELECT j.id, j.submission_id, j.batch_id, j.status, j.isolated, j.attempts, j.max_attempts,
            j.last_error_code, j.locked_until,
            s.type AS submission_type, s.page_path
     FROM git_sync_jobs j
     JOIN submissions s ON s.id = j.submission_id
     WHERE j.batch_id = $1
     ORDER BY j.created_at ASC, j.id ASC`,
    [batch.id],
  );
  const batchJobIds = batchJobs.map((j) => j.id);

  const github = deps.github ?? getContextGitHubClient(ctx);
  const nowMs = (deps.now ?? Date.now)();

  if (batch.pr_number === null) {
    const invalidated = batchJobs.find(isInvalidatedJob);
    const hasActiveLease = batchJobs.some(
      (j) => j.locked_until !== null && new Date(j.locked_until).getTime() > nowMs,
    );
    if ((invalidated || batchJobs.length === 0) && !hasActiveLease) {
      const reason =
        invalidated?.last_error_code === 'base_conflict' ? 'base_conflict' : 'taken_down';
      await abandonBatchForTakedown(ctx, github, batch, false, reason);
      return { status: 'abandoned_takedown', batchId: batch.id };
    }
    return { status: 'batch_initializing' };
  }

  try {
    const pr = await github.getPull(batch.pr_number);
    const prSubmissionIds = extractUuidTokens(pr.body);

    // 1. If PR is already merged on GitHub, finalize merge (including post-merge takedown check!)
    if (pr.merged) {
      const mergeSha = pr.mergeCommitSha ?? pr.headSha;
      await finalizeMergedBatch(ctx, batch, mergeSha, batchJobIds, prSubmissionIds);
      return { status: 'merged', batchId: batch.id, mergeCommitSha: mergeSha };
    }

    // 2. If batch was already marked abandoned in DB (by API takedown / page rebuild) or any job was invalidated/detached
    if (batch.status === 'abandoned') {
      await abandonBatchForTakedown(ctx, github, batch, pr.state === 'open');
      return { status: 'abandoned_takedown', batchId: batch.id };
    }

    let prBodyJobs: Array<{
      id: string;
      batch_id: string | null;
      status: string;
      last_error_code: string | null;
    }> = [];
    if (prSubmissionIds.length > 0) {
      prBodyJobs = await ctx.db.query(
        'SELECT id, batch_id, status, last_error_code FROM git_sync_jobs WHERE submission_id = ANY($1::uuid[])',
        [prSubmissionIds],
      );
    }

    const invalidatedInBatch = batchJobs.find(isInvalidatedJob);
    const invalidatedInPr = prBodyJobs.find(
      (j) => isInvalidatedJob(j) || j.batch_id !== batch.id || j.status !== 'pr_open',
    );
    if (batchJobs.length === 0 || invalidatedInBatch || invalidatedInPr) {
      const code =
        invalidatedInBatch?.last_error_code ?? invalidatedInPr?.last_error_code ?? 'taken_down';
      await abandonBatchForTakedown(
        ctx,
        github,
        batch,
        pr.state === 'open',
        code === 'base_conflict' ? 'base_conflict' : 'taken_down',
      );
      return { status: 'abandoned_takedown', batchId: batch.id };
    }

    // 3. If PR was closed without merging
    if (pr.state === 'closed') {
      await github.deleteRef(`heads/${batch.branch}`).catch(() => {});
      await ctx.db.tx(async (tx) => {
        await tx.query(
          "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
          [batch.id],
        );
        await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
          reason: 'pr_closed',
        });
        const affected = await tx.query<{ id: string; submission_id: string }>(
          `UPDATE git_sync_jobs
           SET status = 'failed_terminal',
               locked_by = null,
               locked_until = null,
               last_error_code = 'pr_closed',
               last_error_message = 'Pull request was closed without merging',
               updated_at = now()
           WHERE batch_id = $1 AND status <> 'failed_terminal'
           RETURNING id, submission_id`,
          [batch.id],
        );
        for (const item of affected) {
          await tx.query(
            "UPDATE submissions SET git_sync_status = 'failed_terminal', updated_at = now() WHERE id = $1",
            [item.submission_id],
          );
          await audit(tx, null, 'git_sync.pr_closed', 'git_sync_job', item.id, {
            prNumber: batch.pr_number,
          });
        }
      });
      return { status: 'pr_closed', batchId: batch.id };
    }

    // 4. If PR conflicts with `main` (mergeable === false; null means GitHub is still computing)
    if (pr.mergeable === false) {
      await github.closePull(batch.pr_number).catch(() => {});
      await github.deleteRef(`heads/${batch.branch}`).catch(() => {});
      await ctx.db.tx(async (tx) => {
        await tx.query(
          "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
          [batch.id],
        );
        await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
          reason: 'merge_conflict',
        });
        for (const j of batchJobs) {
          if (j.status === 'failed_terminal') continue;
          const terminal = j.attempts >= j.max_attempts;
          const nextStatus = terminal ? 'failed_terminal' : 'failed_retryable';
          await tx.query(
            `UPDATE git_sync_jobs
             SET status = $2::git_sync_status,
                 batch_id = CASE WHEN $2::git_sync_status = 'failed_terminal'::git_sync_status THEN batch_id ELSE null END,
                 commit_sha = CASE WHEN $2::git_sync_status = 'failed_terminal'::git_sync_status THEN commit_sha ELSE null END,
                 locked_by = null,
                 locked_until = null,
                 last_error_code = 'merge_conflict',
                 last_error_message = 'Pull request conflicted with main; rebuilding batch',
                 next_attempt_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status <> 'failed_terminal'`,
            [j.id, nextStatus],
          );
          await tx.query(
            'UPDATE submissions SET git_sync_status = $2, updated_at = now() WHERE id = $1',
            [j.submission_id, nextStatus],
          );
          await audit(tx, null, 'git_sync.pr_conflict', 'git_sync_job', j.id, {
            prNumber: batch.pr_number,
            nextStatus,
          });
        }
      });
      return { status: 'conflict_rebuild', batchId: batch.id };
    }

    // Keep head_sha synced with GitHub PR head
    const headSha = pr.headSha;
    if (headSha !== batch.head_sha) {
      await ctx.db.query(
        "UPDATE git_sync_batches SET head_sha = $2, updated_at = now() WHERE id = $1 AND status = 'open'",
        [batch.id, headSha],
      );
    }

    // 5. Inspect CI check runs on headSha
    const checks = await github.getCheckRuns(headSha);
    const failedRun =
      checks.find((r) => r.name === 'check' && isFailedConclusion(r.conclusion)) ??
      checks.find((r) => isFailedConclusion(r.conclusion));

    if (failedRun) {
      await github.closePull(batch.pr_number).catch(() => {});
      await github.deleteRef(`heads/${batch.branch}`).catch(() => {});
      const checkMessage = redactSecrets(
        failedRun.htmlUrl
          ? `CI check '${failedRun.name}' failed (${failedRun.conclusion}): ${failedRun.htmlUrl}`
          : `CI check '${failedRun.name}' failed (${failedRun.conclusion})`,
      );

      if (batchJobs.length >= 2) {
        await ctx.db.tx(async (tx) => {
          await tx.query(
            "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
            [batch.id],
          );
          await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
            reason: 'ci_batch_failed',
          });
          const reset = await tx.query<{ id: string; submission_id: string }>(
            `UPDATE git_sync_jobs
             SET status = 'pending',
                 isolated = true,
                 batch_id = null,
                 commit_sha = null,
                 locked_by = null,
                 locked_until = null,
                 last_error_code = 'ci_batch_failed',
                 last_error_message = $2,
                 next_attempt_at = now(),
                 updated_at = now()
             WHERE batch_id = $1 AND status <> 'failed_terminal'
             RETURNING id, submission_id`,
            [batch.id, checkMessage],
          );
          for (const item of reset) {
            await tx.query(
              "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
              [item.submission_id],
            );
            await audit(tx, null, 'git_sync.batch_isolated', 'git_sync_job', item.id, {
              batchId: batch.id,
              prNumber: batch.pr_number,
              checkUrl: failedRun.htmlUrl,
            });
          }
        });
        return { status: 'isolated_retry', batchId: batch.id };
      }

      await ctx.db.tx(async (tx) => {
        await tx.query(
          "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
          [batch.id],
        );
        await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
          reason: 'ci_failed',
        });
        const failed = await tx.query<{ id: string; submission_id: string }>(
          `UPDATE git_sync_jobs
           SET status = 'failed_terminal',
               locked_by = null,
               locked_until = null,
               last_error_code = 'ci_failed',
               last_error_message = $2,
               updated_at = now()
           WHERE batch_id = $1 AND status <> 'failed_terminal'
           RETURNING id, submission_id`,
          [batch.id, checkMessage],
        );
        for (const item of failed) {
          await tx.query(
            "UPDATE submissions SET git_sync_status = 'failed_terminal', updated_at = now() WHERE id = $1",
            [item.submission_id],
          );
          await audit(tx, null, 'git_sync.ci_failed', 'git_sync_job', item.id, {
            batchId: batch.id,
            prNumber: batch.pr_number,
            checkUrl: failedRun.htmlUrl,
          });
        }
      });
      return { status: 'ci_failed', batchId: batch.id };
    }

    const checkRun = checks.find((r) => r.name === 'check');
    const batchAgeMs = nowMs - new Date(batch.created_at).getTime();

    if (checks.length === 0 || !checkRun) {
      if (batchAgeMs > CHECK_APPEAR_TIMEOUT_MS) {
        await auditAlertOnce(ctx.db, 'git_sync.checks_missing', 'git_sync_batch', batch.id, {
          prNumber: batch.pr_number,
          headSha,
        });
        return { status: 'checks_missing_alert', batchId: batch.id };
      }
      return { status: 'waiting_checks', batchId: batch.id };
    }

    if (checks.some((r) => r.status !== 'completed')) {
      return { status: 'waiting_checks', batchId: batch.id };
    }

    const timedOutRun =
      (isTimedOutOrCancelled(checkRun.conclusion) ? checkRun : undefined) ??
      checks.find((r) => isTimedOutOrCancelled(r.conclusion));

    if (timedOutRun || checkRun.conclusion !== 'success') {
      const targetRun = timedOutRun ?? checkRun;
      await github.closePull(batch.pr_number).catch(() => {});
      await github.deleteRef(`heads/${batch.branch}`).catch(() => {});
      const msg = redactSecrets(
        targetRun.htmlUrl
          ? `CI check '${targetRun.name}' ended with ${targetRun.conclusion}: ${targetRun.htmlUrl}`
          : `CI check '${targetRun.name}' ended with ${targetRun.conclusion}`,
      );

      await ctx.db.tx(async (tx) => {
        await tx.query(
          "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
          [batch.id],
        );
        await audit(tx, null, 'git_sync.batch_abandoned', 'git_sync_batch', batch.id, {
          reason: 'ci_timeout',
        });
        for (const j of batchJobs) {
          if (j.status === 'failed_terminal') continue;
          const alreadyRetriedTimeout = j.last_error_code === 'ci_timeout';
          const terminal =
            !isTimedOutOrCancelled(targetRun.conclusion) ||
            alreadyRetriedTimeout ||
            j.attempts >= j.max_attempts;
          const nextStatus = terminal ? 'failed_terminal' : 'failed_retryable';
          const nextCode = terminal ? 'ci_failed' : 'ci_timeout';
          await tx.query(
            `UPDATE git_sync_jobs
             SET status = $2::git_sync_status,
                 batch_id = CASE WHEN $2::git_sync_status = 'failed_terminal'::git_sync_status THEN batch_id ELSE null END,
                 commit_sha = CASE WHEN $2::git_sync_status = 'failed_terminal'::git_sync_status THEN commit_sha ELSE null END,
                 locked_by = null,
                 locked_until = null,
                 last_error_code = $3,
                 last_error_message = $4,
                 next_attempt_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status <> 'failed_terminal'`,
            [j.id, nextStatus, nextCode, msg],
          );
          await tx.query(
            'UPDATE submissions SET git_sync_status = $2, updated_at = now() WHERE id = $1',
            [j.submission_id, nextStatus],
          );
          await audit(tx, null, `git_sync.${nextCode}`, 'git_sync_job', j.id, {
            prNumber: batch.pr_number,
            checkUrl: targetRun.htmlUrl,
          });
        }
      });
      return {
        status: terminalStatusForTimeout(batchJobs, targetRun.conclusion),
        batchId: batch.id,
      };
    }

    if (!ctx.env.gitSyncAutoMerge) {
      return { status: 'ready_to_merge', batchId: batch.id };
    }

    // B3.5: Fail-closed pre-merge re-read of both batch and jobs right before calling mergePull
    const [liveBatch] = await ctx.db.query<{ status: string }>(
      'SELECT status FROM git_sync_batches WHERE id = $1',
      [batch.id],
    );
    const preMergeJobs = await ctx.db.query<{
      id: string;
      status: string;
      last_error_code: string | null;
    }>('SELECT id, status, last_error_code FROM git_sync_jobs WHERE batch_id = $1', [batch.id]);

    const canMerge =
      liveBatch?.status === 'open' &&
      batchJobs.length > 0 &&
      preMergeJobs.length === batchJobs.length &&
      preMergeJobs.every((j) => j.status === 'pr_open' && j.last_error_code !== 'taken_down');

    if (!canMerge) {
      await abandonBatchForTakedown(ctx, github, batch, true);
      return { status: 'abandoned_takedown', batchId: batch.id };
    }

    try {
      const mergeResult = await github.mergePull(batch.pr_number, headSha, 'merge');
      await github.deleteRef(`heads/${batch.branch}`).catch(() => {});
      await finalizeMergedBatch(ctx, batch, mergeResult.sha, batchJobIds, prSubmissionIds);
      return { status: 'merged', batchId: batch.id, mergeCommitSha: mergeResult.sha };
    } catch (mergeError) {
      if (mergeError instanceof GitHubApiError && mergeError.status === 409) {
        const refreshed = await github.getPull(batch.pr_number);
        if (refreshed.merged) {
          const sha = refreshed.mergeCommitSha ?? refreshed.headSha;
          await finalizeMergedBatch(ctx, batch, sha, batchJobIds, prSubmissionIds);
          return { status: 'merged', batchId: batch.id, mergeCommitSha: sha };
        }
        await ctx.db.query(
          "UPDATE git_sync_batches SET head_sha = $2, updated_at = now() WHERE id = $1 AND status = 'open'",
          [batch.id, refreshed.headSha],
        );
        return { status: 'head_changed', batchId: batch.id };
      }
      if (mergeError instanceof GitHubApiError && mergeError.status === 405) {
        await auditAlertOnce(ctx.db, 'git_sync.merge_blocked', 'git_sync_batch', batch.id, {
          prNumber: batch.pr_number,
          headSha,
          message: mergeError.message,
        });
        return { status: 'merge_blocked', batchId: batch.id };
      }
      throw mergeError;
    }
  } catch (error) {
    if (error instanceof GitHubApiError && error.retryable) {
      return { status: 'transient_error', batchId: batch.id };
    }
    throw error;
  }
}

function terminalStatusForTimeout(
  jobs: readonly BatchJobRow[],
  conclusion: GitHubCheckRun['conclusion'],
): 'ci_failed' | 'ci_timeout_rebuild' {
  if (!isTimedOutOrCancelled(conclusion)) return 'ci_failed';
  const allTerminal = jobs.every(
    (j) => j.last_error_code === 'ci_timeout' || j.attempts >= j.max_attempts,
  );
  return allTerminal ? 'ci_failed' : 'ci_timeout_rebuild';
}
