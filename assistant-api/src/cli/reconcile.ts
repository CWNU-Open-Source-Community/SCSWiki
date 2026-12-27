import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  ListObjectsV2Command,
  S3Client,
  type ListObjectsV2CommandOutput,
} from '@aws-sdk/client-s3';
import { MATERIAL_CDN_ORIGIN } from '@scswiki/shared';
import { z } from 'zod';
import { job as enqueueOutboxJob } from '../content/actions';
import { createDatabase, type Database } from '../db/client';
import { readEnv, type Env } from '../env';
import { createGitHubAppFromEnv } from '../git-sync/github-app';
import { createGitHubClient, type GitHubClient } from '../git-sync/github-client';
import { computeBatchBranch, extractSubmissionTrailers } from '../git-sync/planner';
import { createStorage, type Storage } from '../lib/storage';

export interface ReconcileCliOptions {
  apply?: boolean;
  dryRun?: boolean;
  operator?: string;
}

export interface ReconcileDeps {
  env?: Env;
  db?: Database;
  storage?: Pick<Storage, 'head' | 'close'>;
  github?: GitHubClient | null;
  publicKeys?: readonly string[];
  listPublicKeys?: () => Promise<readonly string[]>;
  s3Send?: (command: ListObjectsV2Command) => Promise<ListObjectsV2CommandOutput>;
  log?: (line: string) => void;
}

export interface ReconcileReport {
  mode: 'dry_run' | 'apply';
  operator: string | null;
  mutatedRows: number;
  attachments: {
    verifiedPublic: number;
    promotedToPublic: Array<{ id: string; publicKey: string }>;
    pendingPromotion: Array<{ id: string; publicKey: string | null; reason: string }>;
    missingPublic: Array<{ id: string; publicKey: string | null; reason: string }>;
    orphanPublicKeys: string[];
  };
  gitSync: {
    syncedFromMain: Array<{ jobId: string; submissionId: string; mergeCommitSha: string }>;
    reattachedOpenPrs: Array<{
      branch: string;
      prNumber: number;
      prUrl: string;
      headSha: string;
      submissionIds: string[];
    }>;
    resetStaleJobs: Array<{ jobId: string; submissionId: string }>;
    abandonedOpenBatches: Array<{ batchId: string; branch: string }>;
  };
}

const operatorSchema = z.string().trim().min(1).max(80);

export async function listS3PublicKeys(
  env: Env,
  sendCommand?: (command: ListObjectsV2Command) => Promise<ListObjectsV2CommandOutput>,
): Promise<string[]> {
  const {
    storageEndpoint: endpoint,
    storageAccessKeyId: accessKeyId,
    storageSecretAccessKey: secretAccessKey,
    storagePublicBucket: pub,
    storageQuarantineBucket: quarantine,
    storagePublicBaseUrl: base,
  } = env;

  if (
    !endpoint ||
    !accessKeyId ||
    !secretAccessKey ||
    !pub ||
    pub === quarantine ||
    base !== MATERIAL_CDN_ORIGIN
  ) {
    return [];
  }

  const client = sendCommand
    ? null
    : new S3Client({
        endpoint,
        region: env.storageRegion,
        credentials: { accessKeyId, secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        forcePathStyle: env.storageForcePathStyle,
        maxAttempts: 2,
        requestHandler: { connectionTimeout: 2000, requestTimeout: 30_000 },
      });
  const send = sendCommand ?? ((command: ListObjectsV2Command) => client!.send(command));

  try {
    const keys: string[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await send(
        new ListObjectsV2Command({
          Bucket: pub,
          Prefix: 'public/',
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of response.Contents ?? []) {
        if (obj.Key && obj.Key.startsWith('public/')) {
          keys.push(obj.Key);
        }
      }
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken);
    return keys;
  } finally {
    client?.destroy();
  }
}

function parseReconcileArgs(input: readonly string[] | ReconcileCliOptions): {
  apply: boolean;
  operator: string | null;
} {
  let apply = false;
  let dryRun = false;
  let rawOperator: string | undefined;

  if (Array.isArray(input)) {
    const parsed = parseArgs({
      args: [...input],
      options: {
        apply: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        operator: { type: 'string' },
      },
      strict: true,
    });
    apply = Boolean(parsed.values.apply);
    dryRun = Boolean(parsed.values['dry-run']);
    rawOperator = parsed.values.operator;
  } else {
    const opts = input as ReconcileCliOptions;
    apply = Boolean(opts.apply);
    dryRun = Boolean(opts.dryRun);
    rawOperator = opts.operator;
  }

  if (apply && dryRun) {
    throw new Error('Cannot specify both --dry-run and --apply');
  }
  const operator = rawOperator !== undefined ? operatorSchema.parse(rawOperator) : null;
  if (apply && !operator) {
    throw new Error('--operator <name> is required when running with --apply');
  }
  return { apply, operator };
}

type AttachmentRecRow = {
  id: string;
  source: 'submission' | 'legacy_import';
  status: 'promoting' | 'public';
  public_key: string | null;
  quarantine_key: string | null;
  size_bytes: number;
};

type SyncJobRecRow = {
  id: string;
  submission_id: string;
  status: 'pending' | 'syncing' | 'pr_open' | 'failed_retryable';
  batch_id: string | null;
  branch: string | null;
  pr_number: number | null;
  decided_at: Date | null;
};

type OpenBatchRecRow = {
  id: string;
  branch: string;
  pr_number: number | null;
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

export async function reconcileRestore(
  args: readonly string[] | ReconcileCliOptions = [],
  deps: ReconcileDeps = {},
): Promise<ReconcileReport> {
  const { apply, operator } = parseReconcileArgs(args);
  const log = deps.log ?? console.log;
  const env = deps.env ?? readEnv();

  const ownsDb = !deps.db;
  const ownsStorage = !deps.storage;
  const db = deps.db ?? createDatabase(env.databaseUrl);
  const storage = deps.storage ?? createStorage(env);

  let github: GitHubClient | null = deps.github ?? null;
  if (
    deps.github === undefined &&
    env.githubRepository &&
    env.githubAppId &&
    env.githubAppInstallationId &&
    env.githubAppPrivateKeyPath
  ) {
    github = createGitHubClient({
      repository: env.githubRepository,
      tokenProvider: createGitHubAppFromEnv(env),
    });
  }

  try {
    const attachmentRows = await db.query<AttachmentRecRow>(
      `SELECT id, source, status, public_key, quarantine_key, size_bytes::float8 AS size_bytes
       FROM attachments
       WHERE status IN ('promoting', 'public')
       ORDER BY id ASC`,
    );

    const registeredPublicKeys = new Set<string>();
    let verifiedPublic = 0;
    const promotedToPublic: Array<{ id: string; publicKey: string; hasQuarantine: boolean }> = [];
    const pendingPromotion: Array<{ id: string; publicKey: string | null; reason: string }> = [];
    const missingPublic: Array<{ id: string; publicKey: string | null; reason: string }> = [];

    for (const row of attachmentRows) {
      if (row.public_key) {
        registeredPublicKeys.add(row.public_key);
      }
      if (!row.public_key) {
        if (row.status === 'public') {
          missingPublic.push({ id: row.id, publicKey: null, reason: 'missing_key' });
        } else {
          pendingPromotion.push({ id: row.id, publicKey: null, reason: 'missing_key' });
        }
        continue;
      }

      const head = await storage.head(row.public_key);
      const expectedSize = Number(row.size_bytes);
      const sizeMatches = head !== null && (head.size < 0 || head.size === expectedSize);

      if (row.status === 'public') {
        if (!head) {
          missingPublic.push({ id: row.id, publicKey: row.public_key, reason: 'missing_object' });
        } else if (!sizeMatches) {
          missingPublic.push({ id: row.id, publicKey: row.public_key, reason: 'size_mismatch' });
        } else {
          verifiedPublic += 1;
        }
      } else {
        if (head && head.size === expectedSize) {
          promotedToPublic.push({
            id: row.id,
            publicKey: row.public_key,
            hasQuarantine: Boolean(row.quarantine_key),
          });
        } else {
          pendingPromotion.push({
            id: row.id,
            publicKey: row.public_key,
            reason: !head ? 'not_uploaded' : 'size_mismatch',
          });
        }
      }
    }

    // F6.6 #11: Skip every key with a public/promoting attachments row (legacy_import included),
    // and ONLY report — NEVER delete — public/ keys without a row.
    const scannedKeys =
      deps.publicKeys ??
      (deps.listPublicKeys
        ? await deps.listPublicKeys()
        : await listS3PublicKeys(env, deps.s3Send));
    const orphanPublicKeys = scannedKeys
      .filter((key) => key.startsWith('public/') && !registeredPublicKeys.has(key))
      .sort();

    // Git sync reconciliation
    const [syncJobs, openBatches] = await Promise.all([
      db.query<SyncJobRecRow>(
        `SELECT j.id, j.submission_id, j.status, j.batch_id, b.branch, b.pr_number, s.decided_at
         FROM git_sync_jobs j
         JOIN submissions s ON s.id = j.submission_id
         LEFT JOIN git_sync_batches b ON b.id = j.batch_id
         WHERE j.status IN ('pending', 'syncing', 'pr_open', 'failed_retryable')
         ORDER BY s.decided_at ASC NULLS LAST, j.id ASC`,
      ),
      db.query<OpenBatchRecRow>(
        "SELECT id, branch, pr_number FROM git_sync_batches WHERE status = 'open' ORDER BY created_at ASC",
      ),
    ]);

    const syncedFromMain: Array<{
      jobId: string;
      submissionId: string;
      mergeCommitSha: string;
      batchId: string | null;
    }> = [];
    const reattachedOpenPrs: Array<{
      branch: string;
      prNumber: number;
      prUrl: string;
      baseSha: string;
      headSha: string;
      jobs: Array<{ jobId: string; submissionId: string; commitSha: string | null }>;
    }> = [];
    const resetStaleJobs: Array<{ jobId: string; submissionId: string }> = [];
    const abandonedOpenBatches: Array<{ batchId: string; branch: string }> = [];

    if (github && syncJobs.length > 0) {
      const mainRef = await github.getRef('heads/main');
      const mainTrailerMap = new Map<string, string>();

      if (mainRef) {
        const decidedTimes = syncJobs
          .map((j) => (j.decided_at ? new Date(j.decided_at).getTime() : null))
          .filter((v): v is number => v !== null && Number.isFinite(v));
        const sinceIso =
          decidedTimes.length > 0
            ? new Date(Math.max(0, Math.min(...decidedTimes) - 60_000)).toISOString()
            : undefined;
        const mainCommits = await github.listCommits({
          sha: mainRef.sha,
          since: sinceIso,
          perPage: 100,
        });
        for (const c of mainCommits) {
          const commitSha = /^[0-9a-f]{40}$/.test(c.sha) ? c.sha : mainRef.sha;
          for (const subId of extractSubmissionTrailers(c.message)) {
            if (!mainTrailerMap.has(subId)) {
              mainTrailerMap.set(subId, commitSha);
            }
          }
        }
      }

      const unsyncedJobs: SyncJobRecRow[] = [];
      for (const j of syncJobs) {
        const mergedSha = mainTrailerMap.get(j.submission_id.toLowerCase());
        if (mergedSha) {
          syncedFromMain.push({
            jobId: j.id,
            submissionId: j.submission_id,
            mergeCommitSha: mergedSha,
            batchId: j.batch_id,
          });
        } else {
          unsyncedJobs.push(j);
        }
      }

      if (unsyncedJobs.length > 0) {
        const openPulls = await github.listPulls({
          state: 'open',
          base: 'main',
          perPage: 100,
        });
        const syncPulls = openPulls.filter((pr) => pr.headRef.startsWith('content-sync/'));
        const jobBySubId = new Map(unsyncedJobs.map((j) => [j.submission_id.toLowerCase(), j]));
        const claimedByOpenPr = new Set<string>();

        for (const pr of syncPulls) {
          const prCommits = await github
            .listCommits({ sha: pr.headSha, perPage: 20 })
            .catch(() => []);
          const commitBySubId = new Map<string, string>();
          for (const c of prCommits) {
            if (mainRef && c.sha === mainRef.sha) break;
            for (const subId of extractSubmissionTrailers(c.message)) {
              if (!commitBySubId.has(subId)) {
                commitBySubId.set(subId, c.sha);
              }
            }
          }

          let matchedJobs: SyncJobRecRow[] = [];
          if (commitBySubId.size > 0) {
            matchedJobs = [...commitBySubId.keys()]
              .map((id) => jobBySubId.get(id))
              .filter((j): j is SyncJobRecRow => Boolean(j && !claimedByOpenPr.has(j.id)));
          }

          if (matchedJobs.length === 0) {
            const bodyIds = extractUuidTokens(pr.body)
              .map((id) => jobBySubId.get(id))
              .filter((j): j is SyncJobRecRow => Boolean(j && !claimedByOpenPr.has(j.id)));
            if (
              bodyIds.length > 0 &&
              computeBatchBranch(bodyIds.map((j) => j.submission_id)) === pr.headRef
            ) {
              matchedJobs = bodyIds;
            }
          }

          if (matchedJobs.length === 0) {
            const byBranch = unsyncedJobs.filter(
              (j) => !claimedByOpenPr.has(j.id) && j.branch === pr.headRef,
            );
            if (byBranch.length > 0) {
              matchedJobs = byBranch;
            } else {
              for (const j of unsyncedJobs) {
                if (
                  !claimedByOpenPr.has(j.id) &&
                  computeBatchBranch([j.submission_id]) === pr.headRef
                ) {
                  matchedJobs = [j];
                  break;
                }
              }
            }
          }

          if (matchedJobs.length > 0 && reattachedOpenPrs.length === 0) {
            for (const j of matchedJobs) claimedByOpenPr.add(j.id);
            reattachedOpenPrs.push({
              branch: pr.headRef,
              prNumber: pr.number,
              prUrl: pr.htmlUrl,
              baseSha: pr.baseSha,
              headSha: pr.headSha,
              jobs: matchedJobs.map((j) => ({
                jobId: j.id,
                submissionId: j.submission_id,
                commitSha: commitBySubId.get(j.submission_id.toLowerCase()) ?? null,
              })),
            });
          }
        }

        for (const j of unsyncedJobs) {
          if (!claimedByOpenPr.has(j.id) && (j.status === 'pr_open' || j.status === 'syncing')) {
            resetStaleJobs.push({ jobId: j.id, submissionId: j.submission_id });
          }
        }
      }
    }

    if (github && openBatches.length > 0) {
      const activePrBranch = reattachedOpenPrs[0]?.branch ?? null;
      const allBatchJobs = await db.query<{ batch_id: string; id: string; status: string }>(
        'SELECT batch_id, id, status FROM git_sync_jobs WHERE batch_id = ANY($1::uuid[])',
        [openBatches.map((b) => b.id)],
      );
      const syncedJobIds = new Set(syncedFromMain.map((s) => s.jobId));

      for (const b of openBatches) {
        if (activePrBranch && b.branch === activePrBranch) continue;
        const jobsOfBatch = allBatchJobs.filter((j) => j.batch_id === b.id);
        const willBeMerged =
          jobsOfBatch.length > 0 &&
          jobsOfBatch.every((j) => j.status === 'synced' || syncedJobIds.has(j.id));
        if (!willBeMerged) {
          abandonedOpenBatches.push({ batchId: b.id, branch: b.branch });
        }
      }
    }

    let mutatedRows = 0;

    if (apply) {
      await db.tx(async (tx) => {
        for (const item of promotedToPublic) {
          const updated = await tx.query(
            `UPDATE attachments
             SET status = 'public',
                 published_at = coalesce(published_at, now()),
                 updated_at = now()
             WHERE id = $1 AND status = 'promoting'
             RETURNING id`,
            [item.id],
          );
          if (updated.length > 0) {
            mutatedRows += 1;
            if (item.hasQuarantine) {
              await enqueueOutboxJob(
                tx,
                'attachment.delete_object',
                { attachmentId: item.id },
                ':reconcile-quarantine',
              );
            }
          }
        }

        for (const item of syncedFromMain) {
          const updated = await tx.query(
            `UPDATE git_sync_jobs
             SET status = 'synced',
                 merge_commit_sha = $2,
                 locked_by = null,
                 locked_until = null,
                 last_error_code = null,
                 last_error_message = null,
                 updated_at = now()
             WHERE id = $1 AND status IN ('pending', 'syncing', 'pr_open', 'failed_retryable')
             RETURNING batch_id`,
            [item.jobId, item.mergeCommitSha],
          );
          if (updated.length > 0) {
            mutatedRows += 1;
            await tx.query(
              "UPDATE submissions SET git_sync_status = 'synced', updated_at = now() WHERE id = $1",
              [item.submissionId],
            );
            if (/^[0-9a-f]{40}$/.test(item.mergeCommitSha)) {
              await tx.query(
                `UPDATE knowledge_patches
                 SET synced_commit = $2, version = version + 1, updated_at = now()
                 WHERE submission_id = $1
                   AND status IN ('active', 'superseded')
                   AND page_source IS DISTINCT FROM ''`,
                [item.submissionId, item.mergeCommitSha],
              );
            }
            await enqueueOutboxJob(tx, 'knowledge.reindex', { commit: item.mergeCommitSha });
          }
        }

        // Mark any open batch whose jobs are all synced as merged
        if (syncedFromMain.length > 0) {
          const defaultMergeSha = syncedFromMain[0].mergeCommitSha;
          const mergedBatches = await tx.query(
            `UPDATE git_sync_batches b
             SET status = 'merged',
                 merge_commit_sha = coalesce(
                   (SELECT j.merge_commit_sha FROM git_sync_jobs j WHERE j.batch_id = b.id AND j.merge_commit_sha IS NOT NULL LIMIT 1),
                   $1
                 ),
                 updated_at = now()
             WHERE b.status = 'open'
               AND EXISTS (SELECT 1 FROM git_sync_jobs j WHERE j.batch_id = b.id)
               AND NOT EXISTS (
                 SELECT 1 FROM git_sync_jobs j WHERE j.batch_id = b.id AND j.status <> 'synced'
               )
             RETURNING id`,
            [defaultMergeSha],
          );
          mutatedRows += mergedBatches.length;
        }

        for (const stale of resetStaleJobs) {
          const updated = await tx.query(
            `UPDATE git_sync_jobs
             SET status = 'pending',
                 batch_id = null,
                 commit_sha = null,
                 locked_by = null,
                 locked_until = null,
                 next_attempt_at = now(),
                 updated_at = now()
             WHERE id = $1 AND status IN ('pr_open', 'syncing')
             RETURNING id`,
            [stale.jobId],
          );
          if (updated.length > 0) {
            mutatedRows += 1;
            await tx.query(
              "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
              [stale.submissionId],
            );
          }
        }

        // Whenever GitHub was checked, abandon all unmatched open batches unconditionally
        if (github) {
          const activePrBranch = reattachedOpenPrs[0]?.branch ?? null;
          const staleOpenBatches = await tx.query<{ id: string; branch: string }>(
            `UPDATE git_sync_batches
             SET status = 'abandoned', updated_at = now()
             WHERE status = 'open' AND ($1::text IS NULL OR branch <> $1)
             RETURNING id, branch`,
            [activePrBranch],
          );
          if (staleOpenBatches.length > 0) {
            mutatedRows += staleOpenBatches.length;
            const staleIds = staleOpenBatches.map((b) => b.id);
            await tx.query(
              `UPDATE git_sync_jobs
               SET batch_id = null, commit_sha = null, locked_by = null, locked_until = null, updated_at = now()
               WHERE batch_id = ANY($1::uuid[]) AND status IN ('pending', 'failed_retryable')`,
              [staleIds],
            );
            for (const b of staleOpenBatches) {
              await tx.query(
                `INSERT INTO audit_logs(actor_type, actor_label, action, entity_type, entity_id, after)
                 VALUES ('cli', $1, 'git_sync.batch_abandoned', 'git_sync_batch', $2, $3::jsonb)`,
                [operator, b.id, JSON.stringify({ branch: b.branch, reason: 'system.reconcile' })],
              );
            }
          }
        }

        for (const prInfo of reattachedOpenPrs) {
          const [existingOpen] = await tx.query<{ id: string }>(
            "SELECT id FROM git_sync_batches WHERE status = 'open' AND branch = $1 LIMIT 1",
            [prInfo.branch],
          );
          let batchRowId: string;
          if (existingOpen) {
            batchRowId = existingOpen.id;
            await tx.query(
              `UPDATE git_sync_batches
               SET base_sha = $2, head_sha = $3, pr_number = $4, pr_url = $5, updated_at = now()
               WHERE id = $1`,
              [batchRowId, prInfo.baseSha, prInfo.headSha, prInfo.prNumber, prInfo.prUrl],
            );
          } else {
            const [inserted] = await tx.query<{ id: string }>(
              `INSERT INTO git_sync_batches(branch, status, base_sha, head_sha, pr_number, pr_url)
               VALUES ($1, 'open', $2, $3, $4, $5)
               RETURNING id`,
              [prInfo.branch, prInfo.baseSha, prInfo.headSha, prInfo.prNumber, prInfo.prUrl],
            );
            batchRowId = inserted.id;
            mutatedRows += 1;
          }

          for (const j of prInfo.jobs) {
            const updated = await tx.query(
              `UPDATE git_sync_jobs
               SET status = 'pr_open',
                   batch_id = $2,
                   commit_sha = coalesce($3, commit_sha),
                   locked_by = null,
                   locked_until = null,
                   updated_at = now()
               WHERE id = $1
                 AND (status <> 'pr_open' OR batch_id IS DISTINCT FROM $2 OR locked_by IS NOT NULL)
               RETURNING id`,
              [j.jobId, batchRowId, j.commitSha],
            );
            if (updated.length > 0) {
              mutatedRows += 1;
              await tx.query(
                "UPDATE submissions SET git_sync_status = 'pr_open', updated_at = now() WHERE id = $1",
                [j.submissionId],
              );
            }
          }
        }

        const reportSnapshot = {
          mode: 'apply' as const,
          operator,
          mutatedRows,
          promotedCount: promotedToPublic.length,
          missingPublicCount: missingPublic.length,
          orphanPublicCount: orphanPublicKeys.length,
          syncedFromMainCount: syncedFromMain.length,
          reattachedOpenPrsCount: reattachedOpenPrs.length,
          resetStaleJobsCount: resetStaleJobs.length,
          abandonedOpenBatchesCount: abandonedOpenBatches.length,
        };

        if (mutatedRows > 0) {
          await tx.query(
            `INSERT INTO audit_logs(actor_type, actor_label, action, entity_type, entity_id, after)
             VALUES ('cli', $1, 'system.reconcile', 'system', 'reconcile', $2::jsonb)`,
            [operator, JSON.stringify(reportSnapshot)],
          );
        }
      });
    }

    const report: ReconcileReport = {
      mode: apply ? 'apply' : 'dry_run',
      operator,
      mutatedRows,
      attachments: {
        verifiedPublic,
        promotedToPublic: promotedToPublic.map(({ id, publicKey }) => ({ id, publicKey })),
        pendingPromotion,
        missingPublic,
        orphanPublicKeys,
      },
      gitSync: {
        syncedFromMain: syncedFromMain.map(({ jobId, submissionId, mergeCommitSha }) => ({
          jobId,
          submissionId,
          mergeCommitSha,
        })),
        reattachedOpenPrs: reattachedOpenPrs.map((p) => ({
          branch: p.branch,
          prNumber: p.prNumber,
          prUrl: p.prUrl,
          headSha: p.headSha,
          submissionIds: p.jobs.map((j) => j.submissionId),
        })),
        resetStaleJobs,
        abandonedOpenBatches,
      },
    };

    log(JSON.stringify(report));
    return report;
  } finally {
    if (ownsStorage) storage.close?.();
    if (ownsDb) await db.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  reconcileRestore(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : 'Reconcile failed');
    process.exitCode = 1;
  });
}
