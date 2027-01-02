import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { docFileOf, pagePathOf, type SubmissionPayload } from '@scswiki/shared';
import { audit, job as enqueueOutboxJob } from '../content/actions';
import { splitPage } from '../content/front-matter';
import { localReader, normalized, overlayReader } from '../content/page-source';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { changed } from '../knowledge/patch-store';
import { sha256 } from '../lib/hmac';
import { createGitHubAppFromEnv } from './github-app';
import {
  createGitHubClient,
  GitHubApiError,
  redactSecrets,
  type GitHubClient,
} from './github-client';
import {
  mutate,
  MutationError,
  type ApprovedSubmission,
  type Mutation,
  type RepoReader,
  type Resolution,
} from './render';
import { PrePushValidationError, validateSubmissionMutation } from './validate';

const execFileAsync = promisify(execFile);

const UUID_TRAILER_RE =
  /^SCS-Submission:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/gim;

const BACKOFF_BASE_SECONDS = [60, 300, 900, 3600, 21600] as const;

const clientCache = new WeakMap<Context, GitHubClient>();

export function getContextGitHubClient(ctx: Context): GitHubClient {
  const existing = clientCache.get(ctx);
  if (existing) return existing;
  if (!ctx.env.githubRepository) {
    throw new Error('SCS_GITHUB_REPOSITORY is not configured');
  }
  const tokenProvider = createGitHubAppFromEnv(ctx.env);
  const client = createGitHubClient({
    repository: ctx.env.githubRepository,
    tokenProvider,
  });
  clientCache.set(ctx, client);
  return client;
}

export function computeBatchKey(submissionIds: readonly string[]): string {
  const sorted = [...submissionIds].sort();
  return sha256(sorted.join(',')).slice(0, 12);
}

export function computeBatchBranch(submissionIds: readonly string[]): string {
  return `content-sync/${computeBatchKey(submissionIds)}`;
}

export function extractSubmissionTrailers(message: string): string[] {
  const ids: string[] = [];
  for (const match of message.matchAll(UUID_TRAILER_RE)) {
    ids.push(match[1].toLowerCase());
  }
  return ids;
}

export function neutralisePrTitleText(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/@/g, '＠')
    .replace(/#/g, '＃')
    .trim();
}

export function buildSubmissionCommitMessage(
  submissionId: string,
  payload: SubmissionPayload,
  title: string,
  creditTrailer: string,
): string {
  const cleanTitle = title.replace(/[\r\n]+/g, ' ').trim();
  const verb =
    payload.type === 'page_revision'
      ? '修订'
      : payload.type === 'quick_fix'
        ? '纠错'
        : payload.type === 'faq_guide' && payload.kind === 'faq'
          ? '补充问答'
          : '收录';
  const subject = cleanTitle.startsWith('快速纠错：')
    ? `content(${payload.type}): ${cleanTitle}`
    : `content(${payload.type}): ${verb} ${cleanTitle}`;
  const safeTrailer = creditTrailer.replace(/[\r\n]+/g, ' ').trim() || 'SCS-Contributor: anonymous';
  return `${subject}\n\nSCS-Submission: ${submissionId}\nSCS-Submission-Type: ${payload.type}\n${safeTrailer}`;
}

export function buildBatchPullRequestText(
  items: ReadonlyArray<{
    submissionId: string;
    type: SubmissionPayload['type'];
    pagePath: string;
    title: string;
  }>,
): { title: string; body: string } {
  const title = `content: 发布 ${items.length} 条社区投稿`;
  const lines = items.map(
    (item) =>
      `- \`${item.submissionId}\` | \`${item.type}\` | \`${item.pagePath}\` — ${neutralisePrTitleText(item.title)}`,
  );
  const body = `自动发布已通过审核的社区投稿（共 ${items.length} 条）：\n\n${lines.join('\n')}\n`;
  return { title, body };
}

export function computeBackoffSeconds(
  attempts: number,
  retryAfterMs?: number | null,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined && retryAfterMs !== null && retryAfterMs > 0) {
    return Math.max(1, Math.ceil(retryAfterMs / 1000));
  }
  const idx = Math.min(BACKOFF_BASE_SECONDS.length - 1, Math.max(0, attempts - 1));
  const base = BACKOFF_BASE_SECONDS[idx];
  return Math.max(1, Math.round(base * (0.9 + random() * 0.2)));
}

export interface GitSyncDeps {
  github?: GitHubClient;
  repoReader?: RepoReader;
  readAtCommit?: (commit: string, docPath: string) => Promise<string | null>;
  now?: () => number;
  random?: () => number;
}

type CandidateRow = {
  id: string;
  submission_id: string;
  status: 'pending' | 'failed_retryable';
  isolated: boolean;
  credit_trailer: string;
  resolution: Resolution | null;
  attempts: number;
  max_attempts: number;
  created_at: Date;
  title: string;
  page_path: string;
  decided_at: Date;
  payload: SubmissionPayload;
};

type AttachmentRow = {
  id: string;
  publicKey: string;
  sha256: string;
  sizeBytes: number;
  ext: string;
};

export type PlanResult =
  | { status: 'idle' | 'batch_open' | 'waiting_interval' }
  | { status: 'already_synced'; syncedSubmissionIds: string[] }
  | { status: 'all_invalid'; failedSubmissionIds: string[] }
  | {
      status: 'pr_open';
      batchId: string;
      branch: string;
      prNumber: number;
      prUrl: string;
      headSha: string;
      submissionIds: string[];
      mergedFromBaseIds: string[];
    }
  | { status: 'retry_scheduled'; errorCode: string };

async function readGitBlobAtCommit(
  rootDir: string | undefined,
  commit: string,
  docPath: string,
): Promise<string | null> {
  if (!rootDir) return null;
  try {
    const { stdout } = await execFileAsync('git', ['show', `${commit}:${docPath}`], {
      cwd: rootDir,
      timeout: 4_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

export async function syncStandaloneContentClone(
  contentRepoDir: string | undefined,
  targetMainSha: string,
  servingDir = process.cwd(),
): Promise<boolean> {
  if (!contentRepoDir) return false;
  let cwd: string;
  let serving: string;
  try {
    [cwd, serving] = await Promise.all([realpath(contentRepoDir), realpath(servingDir)]);
  } catch {
    return false;
  }
  // Never fetch/reset the serving checkout, a nested repository, or a parent directory.
  if (cwd === serving || cwd.startsWith(serving + sep) || serving.startsWith(cwd + sep)) {
    return false;
  }
  const gitDir = await stat(join(cwd, '.git')).catch(() => null);
  if (!gitDir?.isDirectory()) return false;

  const childEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    CI: 'true',
    GIT_TERMINAL_PROMPT: '0',
  };
  const git = async (...args: string[]) =>
    (await execFileAsync('git', args, { cwd, env: childEnv, timeout: 60_000 })).stdout.trim();

  try {
    const topLevel = await realpath(await git('rev-parse', '--show-toplevel'));
    if (topLevel !== cwd) return false;
    const head = await git('rev-parse', 'HEAD');
    if (head === targetMainSha) return false;
    const origin = await git('remote', 'get-url', 'origin').catch(() => '');
    if (!origin) return false;
    await git('fetch', 'origin', 'main');
    await git('reset', '--hard', 'origin/main');
    return true;
  } catch {
    return false;
  }
}

async function recoverOrphanedSyncingJobs(ctx: Context): Promise<void> {
  const hasOrphans = await ctx.db.query(
    `SELECT 1 FROM git_sync_jobs
     WHERE status = 'syncing'
       AND batch_id IS NULL
       AND (locked_until IS NULL OR locked_until < now())
     LIMIT 1`,
  );
  if (hasOrphans.length === 0) return;

  await ctx.db.tx(async (tx) => {
    const orphans = await tx.query<{
      id: string;
      submission_id: string;
      attempts: number;
      max_attempts: number;
      last_error_code: string | null;
    }>(
      `SELECT id, submission_id, attempts, max_attempts, last_error_code
       FROM git_sync_jobs
       WHERE status = 'syncing'
         AND batch_id IS NULL
         AND (locked_until IS NULL OR locked_until < now())
       FOR UPDATE SKIP LOCKED`,
    );
    for (const j of orphans) {
      if (j.last_error_code === 'taken_down') continue;
      const terminal = j.attempts >= j.max_attempts;
      const nextStatus = terminal ? 'failed_terminal' : 'failed_retryable';
      const delay = computeBackoffSeconds(j.attempts);
      await tx.query(
        `UPDATE git_sync_jobs
         SET status = $2::git_sync_status,
             batch_id = null,
             locked_by = null,
             locked_until = null,
             last_error_code = 'lease_expired',
             last_error_message = 'Worker lease expired before batch registration',
             next_attempt_at = CASE WHEN $2::git_sync_status = 'failed_retryable'::git_sync_status THEN now() + $3 * interval '1 second' ELSE next_attempt_at END,
             updated_at = now()
         WHERE id = $1`,
        [j.id, nextStatus, delay],
      );
      await tx.query(
        'UPDATE submissions SET git_sync_status = $2, updated_at = now() WHERE id = $1',
        [j.submission_id, nextStatus],
      );
      await audit(tx, null, `git_sync.${nextStatus}`, 'git_sync_job', j.id, {
        reason: 'orphan_lease_expired',
      });
    }
  });
}

async function cleanupExpiredOpenBatchWithoutPr(ctx: Context): Promise<boolean> {
  await recoverOrphanedSyncingJobs(ctx);

  const [openBatch] = await ctx.db.query<{ id: string; pr_number: number | null }>(
    "SELECT id, pr_number FROM git_sync_batches WHERE status = 'open' LIMIT 1",
  );
  if (!openBatch) return false;
  if (openBatch.pr_number !== null) return true;

  const activeLease = await ctx.db.query(
    "SELECT 1 FROM git_sync_jobs WHERE batch_id = $1 AND status = 'syncing' AND locked_until > now() LIMIT 1",
    [openBatch.id],
  );
  if (activeLease.length > 0) return true;

  await ctx.db.tx(async (tx) => {
    const abandoned = await tx.query(
      "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open' AND pr_number IS NULL RETURNING id",
      [openBatch.id],
    );
    if (!abandoned.length) return;
    const stuckJobs = await tx.query<{
      id: string;
      submission_id: string;
      attempts: number;
      max_attempts: number;
    }>(
      "SELECT id, submission_id, attempts, max_attempts FROM git_sync_jobs WHERE batch_id = $1 AND status = 'syncing' FOR UPDATE",
      [openBatch.id],
    );
    for (const j of stuckJobs) {
      const terminal = j.attempts >= j.max_attempts;
      const nextStatus = terminal ? 'failed_terminal' : 'failed_retryable';
      const delay = computeBackoffSeconds(j.attempts);
      await tx.query(
        `UPDATE git_sync_jobs
         SET status = $2::git_sync_status, batch_id = null, locked_by = null, locked_until = null,
             last_error_code = 'lease_expired', last_error_message = 'Worker lease expired during batch creation',
             next_attempt_at = CASE WHEN $2::git_sync_status = 'failed_retryable'::git_sync_status THEN now() + $3 * interval '1 second' ELSE next_attempt_at END,
             updated_at = now()
         WHERE id = $1`,
        [j.id, nextStatus, delay],
      );
      await tx.query(
        'UPDATE submissions SET git_sync_status = $2, updated_at = now() WHERE id = $1',
        [j.submission_id, nextStatus],
      );
      await audit(tx, null, `git_sync.${nextStatus}`, 'git_sync_job', j.id, {
        reason: 'lease_expired',
      });
    }
  });
  return false;
}

async function markJobTerminal(
  tx: Sql,
  jobId: string,
  submissionId: string,
  code: string,
  rawMessage: string,
): Promise<void> {
  const message = redactSecrets(rawMessage);
  const updated = await tx.query(
    `UPDATE git_sync_jobs
     SET status = 'failed_terminal', batch_id = null, locked_by = null, locked_until = null,
         last_error_code = $2, last_error_message = $3, updated_at = now()
     WHERE id = $1 AND status = 'syncing' AND last_error_code IS DISTINCT FROM 'taken_down'
     RETURNING id`,
    [jobId, code, message],
  );
  if (!updated.length) return;
  await tx.query(
    "UPDATE submissions SET git_sync_status = 'failed_terminal', updated_at = now() WHERE id = $1",
    [submissionId],
  );
  await audit(tx, null, 'git_sync.failed_terminal', 'git_sync_job', jobId, {
    code,
    message,
  });
}

async function markJobSyncedDirect(
  tx: Sql,
  jobId: string,
  submissionId: string,
  mergeCommitSha: string,
): Promise<boolean> {
  const validSha = /^[0-9a-f]{40}$/.test(mergeCommitSha);
  const updated = await tx.query(
    `UPDATE git_sync_jobs
     SET status = 'synced', batch_id = null, merge_commit_sha = $2,
         locked_by = null, locked_until = null,
         last_error_code = null, last_error_message = null, updated_at = now()
     WHERE id = $1 AND status IN ('pending', 'failed_retryable', 'syncing')
     RETURNING id`,
    [jobId, mergeCommitSha],
  );
  if (!updated.length) return false;
  await tx.query(
    "UPDATE submissions SET git_sync_status = 'synced', updated_at = now() WHERE id = $1",
    [submissionId],
  );
  if (validSha) {
    await tx.query(
      `UPDATE knowledge_patches
       SET synced_commit = $2, version = version + 1, updated_at = now()
       WHERE submission_id = $1 AND status IN ('active', 'superseded') AND page_source IS DISTINCT FROM ''`,
      [submissionId, mergeCommitSha],
    );
  }
  await enqueueOutboxJob(tx, 'knowledge.reindex', { commit: mergeCommitSha });
  await audit(tx, null, 'git_sync.synced', 'git_sync_job', jobId, {
    mergeCommitSha,
    source: 'main_trailer',
  });
  return true;
}

export async function planNextBatch(ctx: Context, deps: GitSyncDeps = {}): Promise<PlanResult> {
  if (await cleanupExpiredOpenBatchWithoutPr(ctx)) {
    return { status: 'batch_open' };
  }

  const nowMs = (deps.now ?? Date.now)();
  const random = deps.random ?? Math.random;

  const candidates = await ctx.db.query<CandidateRow>(`
    SELECT j.id, j.submission_id, j.status, j.isolated, j.credit_trailer, j.resolution,
           j.attempts, j.max_attempts, j.created_at,
           s.title, s.page_path, s.decided_at,
           coalesce(sr.payload, s.payload) AS payload
    FROM git_sync_jobs j
    JOIN submissions s ON s.id = j.submission_id AND s.status = 'approved'
    LEFT JOIN submission_revisions sr
      ON sr.submission_id = s.id AND sr.revision_no = s.current_revision_no
    WHERE j.status IN ('pending', 'failed_retryable')
      AND j.next_attempt_at <= now()
      AND (j.locked_until IS NULL OR j.locked_until < now())
      AND j.attempts < j.max_attempts
      AND NOT EXISTS (
        SELECT 1
        FROM submission_attachments sa
        JOIN attachments a ON a.id = sa.attachment_id
        WHERE sa.submission_id = s.id AND a.status <> 'public'
      )
      AND NOT EXISTS (
        SELECT 1
        FROM knowledge_patches kp
        WHERE kp.status = 'active'
          AND kp.page_source = ''
          AND kp.target_url = CASE WHEN s.page_path = '/' THEN '/' ELSE rtrim(s.page_path, '/') END
      )
    ORDER BY s.decided_at ASC, j.created_at ASC, j.id ASC
  `);

  const hiddenFiltered: CandidateRow[] = [];
  if (candidates.length > 0) {
    const hiddenPages = new Set(
      (
        await ctx.db.query<{ target_url: string }>(
          "SELECT target_url FROM knowledge_patches WHERE status = 'active' AND page_source = ''",
        )
      ).map((r) => r.target_url),
    );
    for (const row of candidates) {
      if (!hiddenPages.has(normalized(row.page_path))) {
        hiddenFiltered.push(row);
      }
    }
  }

  if (hiddenFiltered.length === 0) {
    return { status: 'idle' };
  }

  // Timing / interval gate (F5.6)
  const minInterval = ctx.env.gitSyncMinIntervalSeconds;
  if (minInterval > 0) {
    const [timing] = await ctx.db.query<{
      last_created: Date | null;
      last_merged: Date | null;
      manual_run: Date | null;
    }>(`
      SELECT
        (SELECT max(created_at) FROM git_sync_batches) AS last_created,
        (SELECT max(updated_at) FROM git_sync_batches WHERE status = 'merged') AS last_merged,
        (SELECT max(occurred_at) FROM audit_logs WHERE action = 'git_sync.run') AS manual_run
    `);
    const lastCreatedMs = timing?.last_created ? new Date(timing.last_created).getTime() : null;
    const lastMergedMs = timing?.last_merged ? new Date(timing.last_merged).getTime() : null;
    const manualRunMs = timing?.manual_run ? new Date(timing.manual_run).getTime() : null;
    const oldestMs = Math.min(...hiddenFiltered.map((c) => new Date(c.created_at).getTime()));
    const hasManualTrigger =
      manualRunMs !== null &&
      manualRunMs >= oldestMs &&
      (lastCreatedMs === null || manualRunMs > lastCreatedMs);

    if (!hasManualTrigger) {
      const oldestAgeSec = (nowMs - oldestMs) / 1000;
      const readyByQueue = oldestAgeSec >= minInterval || hiddenFiltered.length >= 10;
      const readyByMerge = lastMergedMs === null || (nowMs - lastMergedMs) / 1000 >= minInterval;
      if (!readyByQueue || !readyByMerge) {
        return { status: 'waiting_interval' };
      }
    }
  }

  // Pick 1..gitSyncMaxBatch jobs. If an isolated job is picked, batch size is strictly 1.
  const maxBatch = Math.max(1, Math.min(10, ctx.env.gitSyncMaxBatch));
  const picked = hiddenFiltered[0].isolated
    ? [hiddenFiltered[0]]
    : hiddenFiltered.filter((c) => !c.isolated).slice(0, maxBatch);

  // Claim picked jobs with a 5-minute lease (status -> 'syncing', attempts + 1)
  const claimed = await ctx.db.tx(async (tx) => {
    const open = await tx.query("SELECT 1 FROM git_sync_batches WHERE status = 'open' LIMIT 1");
    if (open.length > 0) return [] as CandidateRow[];

    const out: CandidateRow[] = [];
    for (const candidate of picked) {
      const rows = await tx.query<{ attempts: number }>(
        `UPDATE git_sync_jobs
         SET status = 'syncing',
             attempts = attempts + 1,
             locked_by = $2,
             locked_until = now() + interval '5 minutes',
             updated_at = now()
         WHERE id = $1
           AND status IN ('pending', 'failed_retryable')
           AND next_attempt_at <= now()
           AND (locked_until IS NULL OR locked_until < now())
           AND attempts < max_attempts
         RETURNING attempts`,
        [candidate.id, ctx.env.workerId],
      );
      if (rows.length > 0) {
        await tx.query(
          "UPDATE submissions SET git_sync_status = 'syncing', updated_at = now() WHERE id = $1",
          [candidate.submission_id],
        );
        await audit(tx, null, 'git_sync.syncing', 'git_sync_job', candidate.id, {
          attempts: rows[0].attempts,
        });
        out.push({ ...candidate, attempts: rows[0].attempts });
      }
    }
    return out;
  });

  if (claimed.length === 0) {
    return { status: 'idle' };
  }

  let batchUuid: string | null = null;

  try {
    const github = deps.github ?? getContextGitHubClient(ctx);

    // F5.7 Step 1: Check `main` commits since earliest decided_at for `SCS-Submission: <id>` trailer
    const mainRef = await github.getRef('heads/main');
    if (!mainRef) {
      throw new GitHubApiError('Repository main branch ref not found', 404, 'not_found', false);
    }

    const earliestDecidedMs = Math.min(...claimed.map((c) => new Date(c.decided_at).getTime()));
    const sinceIso = new Date(Math.max(0, earliestDecidedMs - 60_000)).toISOString();
    const mainCommits = await github.listCommits({
      sha: mainRef.sha,
      since: sinceIso,
      perPage: 100,
    });

    const mainTrailerCommit = new Map<string, string>();
    for (const commit of mainCommits) {
      const commitSha = /^[0-9a-f]{40}$/.test(commit.sha) ? commit.sha : mainRef.sha;
      for (const subId of extractSubmissionTrailers(commit.message)) {
        if (!mainTrailerCommit.has(subId)) {
          mainTrailerCommit.set(subId, commitSha);
        }
      }
    }

    const alreadySyncedIds: string[] = [];
    const remaining: CandidateRow[] = [];
    for (const item of claimed) {
      const mergedSha = mainTrailerCommit.get(item.submission_id.toLowerCase());
      if (mergedSha) {
        alreadySyncedIds.push(item.submission_id);
      } else {
        remaining.push(item);
      }
    }

    if (alreadySyncedIds.length > 0) {
      await ctx.db.tx(async (tx) => {
        for (const item of claimed) {
          const mergedSha = mainTrailerCommit.get(item.submission_id.toLowerCase());
          if (mergedSha) {
            await markJobSyncedDirect(tx, item.id, item.submission_id, mergedSha);
          }
        }
      });
      await changed(ctx);
    }

    if (remaining.length === 0) {
      return { status: 'already_synced', syncedSubmissionIds: alreadySyncedIds };
    }

    // Sequentially apply `mutate` + `validateSubmissionMutation` over RepoReader overlay
    if (!deps.repoReader) {
      await syncStandaloneContentClone(ctx.env.contentRepoDir, mainRef.sha);
    }
    let currentRepo: RepoReader = deps.repoReader ?? localReader(ctx.env.contentRepoDir);
    const validItems: Array<{
      row: CandidateRow;
      approved: ApprovedSubmission;
      mutation: Mutation;
      mergedFromBase: boolean;
      commitSha?: string;
    }> = [];
    const failedSubmissionIds: string[] = [];

    for (const row of remaining) {
      const attachments = await ctx.db.query<AttachmentRow>(
        `SELECT a.id, a.public_key AS "publicKey", a.sha256,
                a.size_bytes::float8 AS "sizeBytes", a.extension AS ext
         FROM submission_attachments sa
         JOIN attachments a ON a.id = sa.attachment_id
         WHERE sa.submission_id = $1 AND a.status = 'public' AND a.public_key IS NOT NULL
         ORDER BY sa.position ASC`,
        [row.submission_id],
      );

      if (row.payload.type === 'course_material') {
        const readyIds = new Set(attachments.map((a) => a.id));
        if (row.payload.files.some((f) => !readyIds.has(f.attachmentId))) {
          await ctx.db.tx(async (tx) => {
            await tx.query(
              `UPDATE git_sync_jobs
               SET status = 'pending', attempts = GREATEST(0, attempts - 1),
                   locked_by = null, locked_until = null, updated_at = now()
               WHERE id = $1 AND status = 'syncing'`,
              [row.id],
            );
            await tx.query(
              "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
              [row.submission_id],
            );
          });
          continue;
        }
      }

      let baseBody: string | null | undefined;
      let mergedFromBase = false;
      const p = row.payload;

      if (p.type === 'page_revision' || p.type === 'quick_fix') {
        const docPath = docFileOf(p.pagePath);
        const currentFile = await currentRepo.read(docPath);
        if (currentFile === null) {
          await ctx.db.tx((tx) =>
            markJobTerminal(
              tx,
              row.id,
              row.submission_id,
              'base_conflict',
              'Target page missing on main',
            ),
          );
          failedSubmissionIds.push(row.submission_id);
          continue;
        }
        const currentHash = sha256(currentFile);
        const currentBody = splitPage(currentFile).body;

        if (row.resolution && 'againstBody' in row.resolution) {
          baseBody = row.resolution.againstBody;
          mergedFromBase = currentBody !== row.resolution.againstBody;
        } else if (currentHash === p.baseSha256) {
          baseBody = currentBody;
          mergedFromBase = false;
        } else {
          const readCommit =
            deps.readAtCommit ??
            ((c: string, fp: string) => readGitBlobAtCommit(ctx.env.contentRepoDir, c, fp));
          const originalRaw = await readCommit(p.baseCommit, docPath);
          if (originalRaw !== null && sha256(originalRaw) === p.baseSha256) {
            baseBody = splitPage(originalRaw).body;
            mergedFromBase = true;
          } else {
            baseBody = p.type === 'quick_fix' ? currentBody : null;
            mergedFromBase = true;
          }
        }
      }

      const approved: ApprovedSubmission = {
        id: row.submission_id,
        payload: row.payload,
        baseBody,
        attachments,
        resolution: row.resolution,
        creditTrailer: row.credit_trailer,
        approvedAt: new Date(row.decided_at),
      };

      try {
        const mutation = await mutate(approved, currentRepo);
        const nextRepo = overlayReader(
          currentRepo,
          new Map(mutation.map((file) => [file.path, file.content])),
        );
        await validateSubmissionMutation({
          submission: approved,
          mutation,
          beforeRepo: currentRepo,
          afterRepo: nextRepo,
          contentRepoDir: ctx.env.contentRepoDir,
        });
        currentRepo = nextRepo;
        validItems.push({ row, approved, mutation, mergedFromBase });
      } catch (error) {
        failedSubmissionIds.push(row.submission_id);
        if (error instanceof PrePushValidationError) {
          await ctx.db.tx((tx) =>
            markJobTerminal(tx, row.id, row.submission_id, 'validation_failed', error.message),
          );
        } else if (error instanceof MutationError) {
          if (error.code === 'attachments_not_ready') {
            await ctx.db.tx(async (tx) => {
              await tx.query(
                `UPDATE git_sync_jobs
                 SET status = 'pending', attempts = GREATEST(0, attempts - 1),
                     locked_by = null, locked_until = null, updated_at = now()
                 WHERE id = $1 AND status = 'syncing'`,
                [row.id],
              );
              await tx.query(
                "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
                [row.submission_id],
              );
            });
          } else {
            const errorCode =
              error.code === 'base_conflict' || error.code === 'quote_not_found'
                ? 'base_conflict'
                : 'validation_failed';
            await ctx.db.tx((tx) =>
              markJobTerminal(
                tx,
                row.id,
                row.submission_id,
                errorCode,
                `${error.code}: ${error.message}`,
              ),
            );
          }
        } else {
          throw error;
        }
      }
    }

    if (validItems.length === 0) {
      return { status: 'all_invalid', failedSubmissionIds };
    }

    const submissionIds = validItems.map((v) => v.row.submission_id);
    const branch = computeBatchBranch(submissionIds);

    // Create the open batch row in DB and attach remaining valid jobs
    batchUuid = await ctx.db.tx(async (tx) => {
      const open = await tx.query("SELECT 1 FROM git_sync_batches WHERE status = 'open' LIMIT 1");
      if (open.length > 0) return null;
      const [batch] = await tx.query<{ id: string }>(
        "INSERT INTO git_sync_batches(branch, status, base_sha) VALUES ($1, 'open', $2) RETURNING id",
        [branch, mainRef.sha],
      );
      for (const item of validItems) {
        await tx.query(
          "UPDATE git_sync_jobs SET batch_id = $2, updated_at = now() WHERE id = $1 AND status = 'syncing'",
          [item.row.id, batch.id],
        );
      }
      return batch.id;
    });

    if (!batchUuid) {
      // Another worker opened a batch concurrently; release our syncing leases cleanly
      await ctx.db.tx(async (tx) => {
        for (const item of validItems) {
          await tx.query(
            `UPDATE git_sync_jobs
             SET status = 'pending', attempts = GREATEST(0, attempts - 1),
                 locked_by = null, locked_until = null, updated_at = now()
             WHERE id = $1 AND status = 'syncing'`,
            [item.row.id],
          );
          await tx.query(
            "UPDATE submissions SET git_sync_status = 'pending', updated_at = now() WHERE id = $1",
            [item.row.submission_id],
          );
        }
      });
      return { status: 'batch_open' };
    }

    // F5.7 Step 2: Check existing branch ref & trailers
    let headSha: string | null = null;
    const existingBranch = await github.getRef(`heads/${branch}`);
    if (existingBranch) {
      const branchLog = await github.listCommits({
        sha: existingBranch.sha,
        perPage: validItems.length + 5,
      });
      const mainIdx = branchLog.findIndex((c) => c.sha === mainRef.sha);
      let branchCommits =
        mainIdx >= 0 ? branchLog.slice(0, mainIdx).reverse() : [...branchLog].reverse();
      const anchoredOnMain =
        mainIdx >= 0 ||
        (branchCommits.length === validItems.length &&
          branchCommits[0]?.parents.includes(mainRef.sha));

      if (anchoredOnMain && branchCommits.length === validItems.length) {
        const matchesAll = branchCommits.every((commit, idx) => {
          const trailers = extractSubmissionTrailers(commit.message);
          return (
            trailers.length === 1 && trailers[0] === validItems[idx].row.submission_id.toLowerCase()
          );
        });
        if (matchesAll) {
          headSha = existingBranch.sha;
          branchCommits.forEach((commit, idx) => {
            validItems[idx].commitSha = commit.sha;
          });
        }
      }

      if (!headSha) {
        await github.deleteRef(`heads/${branch}`);
      }
    }

    // F5.7 Step 4: Create blobs, tree, commit per submission, and branch ref when needed
    if (!headSha) {
      const baseCommit = await github.getCommit(mainRef.sha);
      let parentSha = mainRef.sha;
      let currentTreeSha = baseCommit.treeSha;

      for (const item of validItems) {
        const treeEntries: Array<{ path: string; sha: string }> = [];
        for (const file of item.mutation) {
          const blob = await github.createBlob(file.content, 'utf-8');
          treeEntries.push({ path: file.path, sha: blob.sha });
        }
        const tree = await github.createTree(currentTreeSha, treeEntries);
        const message = buildSubmissionCommitMessage(
          item.row.submission_id,
          item.row.payload,
          item.row.title,
          item.row.credit_trailer,
        );
        const commit = await github.createCommit({
          message,
          tree: tree.sha,
          parents: [parentSha],
        });
        item.commitSha = commit.sha;
        parentSha = commit.sha;
        currentTreeSha = commit.treeSha || tree.sha;
      }

      try {
        await github.createRef(`refs/heads/${branch}`, parentSha);
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 422) {
          await github.updateRef(`heads/${branch}`, parentSha, true);
        } else {
          throw error;
        }
      }
      headSha = parentSha;
    }

    // F5.7 Step 3: Check open PR for head branch -> reuse, else create PR
    const existingPulls = await github.listPulls({
      state: 'open',
      head: branch,
      base: 'main',
    });
    let pr = existingPulls.find((p) => p.headRef === branch) ?? null;
    if (!pr) {
      const prText = buildBatchPullRequestText(
        validItems.map((v) => ({
          submissionId: v.row.submission_id,
          type: v.row.payload.type,
          pagePath: pagePathOf(v.row.payload),
          title: v.row.title,
        })),
      );
      pr = await github.createPull({
        title: prText.title,
        head: branch,
        base: 'main',
        body: prText.body,
      });
    }

    const activeBatchId = batchUuid;
    const finalHeadSha = headSha;
    await ctx.db.tx(async (tx) => {
      await tx.query(
        `UPDATE git_sync_batches
         SET base_sha = $2, head_sha = $3, pr_number = $4, pr_url = $5, updated_at = now()
         WHERE id = $1 AND status = 'open'`,
        [activeBatchId, mainRef.sha, finalHeadSha, pr.number, pr.htmlUrl],
      );
      for (const item of validItems) {
        const moved = await tx.query(
          `UPDATE git_sync_jobs
           SET status = 'pr_open',
               batch_id = $2,
               commit_sha = $3,
               locked_by = null,
               locked_until = null,
               last_error_code = CASE WHEN last_error_code = 'ci_timeout' THEN 'ci_timeout' ELSE null END,
               last_error_message = CASE WHEN last_error_code = 'ci_timeout' THEN last_error_message ELSE null END,
               updated_at = now()
           WHERE id = $1 AND status = 'syncing'
           RETURNING id`,
          [item.row.id, activeBatchId, item.commitSha ?? null],
        );
        if (moved.length > 0) {
          await tx.query(
            "UPDATE submissions SET git_sync_status = 'pr_open', updated_at = now() WHERE id = $1",
            [item.row.submission_id],
          );
          await audit(tx, null, 'git_sync.pr_open', 'git_sync_job', item.row.id, {
            batchId: activeBatchId,
            branch,
            prNumber: pr.number,
            commitSha: item.commitSha,
            mergedFromBase: item.mergedFromBase,
          });
        }
      }
    });

    return {
      status: 'pr_open',
      batchId: activeBatchId,
      branch,
      prNumber: pr.number,
      prUrl: pr.htmlUrl,
      headSha: finalHeadSha,
      submissionIds,
      mergedFromBaseIds: validItems.filter((v) => v.mergedFromBase).map((v) => v.row.submission_id),
    };
  } catch (error) {
    const apiErr = error instanceof GitHubApiError ? error : null;
    const retryable =
      apiErr === null || apiErr.retryable || apiErr.status === 422 || apiErr.status === 409;
    const errorCode = apiErr?.code ?? 'sync_error';
    const errorMessage = redactSecrets(
      error instanceof Error ? error.message : 'Git sync planner failed',
    );
    const retryAfterMs = apiErr?.retryAfterMs ?? null;

    await ctx.db.tx(async (tx) => {
      if (batchUuid) {
        await tx.query(
          "UPDATE git_sync_batches SET status = 'abandoned', updated_at = now() WHERE id = $1 AND status = 'open'",
          [batchUuid],
        );
      }
      for (const item of claimed) {
        const [live] = await tx.query<{
          status: string;
          attempts: number;
          max_attempts: number;
          last_error_code: string | null;
        }>(
          'SELECT status, attempts, max_attempts, last_error_code FROM git_sync_jobs WHERE id = $1 FOR UPDATE',
          [item.id],
        );
        if (!live || live.status !== 'syncing' || live.last_error_code === 'taken_down') {
          continue;
        }
        const isTerminal = !retryable || live.attempts >= live.max_attempts;
        const nextStatus = isTerminal ? 'failed_terminal' : 'failed_retryable';
        const delaySec = computeBackoffSeconds(live.attempts, retryAfterMs, random);
        await tx.query(
          `UPDATE git_sync_jobs
           SET status = $2::git_sync_status,
               batch_id = null,
               locked_by = null,
               locked_until = null,
               last_error_code = $3,
               last_error_message = $4,
               next_attempt_at = CASE WHEN $2::git_sync_status = 'failed_retryable'::git_sync_status THEN now() + $5 * interval '1 second' ELSE next_attempt_at END,
               updated_at = now()
           WHERE id = $1`,
          [item.id, nextStatus, errorCode, errorMessage, delaySec],
        );
        await tx.query(
          'UPDATE submissions SET git_sync_status = $2, updated_at = now() WHERE id = $1',
          [item.submission_id, nextStatus],
        );
        await audit(tx, null, `git_sync.${nextStatus}`, 'git_sync_job', item.id, {
          code: errorCode,
          message: errorMessage,
        });
      }
    });

    return { status: 'retry_scheduled', errorCode };
  }
}
