import { docFileOf, payloadSchemaByType, type SubmissionPayload } from '@scswiki/shared';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import type { Resolution } from '../db/schema';
import { audit } from '../content/actions';
import { splitPage } from '../content/front-matter';
import {
  checkedMutation,
  contains,
  localReader,
  normalized,
  original,
  overlayReader,
} from '../content/page-source';
import { fail } from '../http/errors';
import { sha256 } from '../lib/hmac';
import { pageChunks, type Chunks } from './patch-chunker';
import { storeChunks } from './patch-store';

export type RebuildOptions = {
  resolve?: { submissionId: string; resolution: Resolution };
  excludeSubmissionId?: string;
  ignoreHidden?: boolean;
};

type CandidateRow = {
  patchId: string;
  submissionId: string;
  status: string;
  version: number;
  syncedCommit: string | null;
  payload: SubmissionPayload;
  decidedAt: Date | string;
  jobId: string | null;
  jobStatus: string | null;
  batchId: string | null;
  resolution: Resolution | null;
  commitSha: string | null;
  mergeCommitSha: string | null;
  lastErrorCode: string | null;
};

type RebuildPlan = {
  signature: string;
  contained: CandidateRow[];
  unmerged: CandidateRow[];
  last: { patchId: string; submissionId: string; pageSource: string } | null;
  chunks: Chunks;
  failed: CandidateRow[];
};

export async function pageLock(tx: Sql, pagePath: string): Promise<void> {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('page:' || $1, 0))", [
    normalized(pagePath),
  ]);
}

export async function assertVisible(tx: Sql, pagePath: string): Promise<void> {
  const hidden = await tx.query(
    "SELECT 1 FROM knowledge_patches WHERE target_url=$1 AND op='replace_page' AND status='active' AND page_source=''",
    [normalized(pagePath)],
  );
  if (hidden.length > 0) fail('page_taken_down');
}

async function queryCandidates(
  db: Sql,
  targetUrl: string,
  options?: RebuildOptions,
): Promise<CandidateRow[]> {
  const rows = await db.query<CandidateRow>(
    `SELECT p.id AS "patchId",
            p.submission_id AS "submissionId",
            p.status,
            p.version,
            p.synced_commit AS "syncedCommit",
            s.payload,
            s.decided_at AS "decidedAt",
            j.id AS "jobId",
            j.status AS "jobStatus",
            j.batch_id AS "batchId",
            j.resolution,
            j.commit_sha AS "commitSha",
            j.merge_commit_sha AS "mergeCommitSha",
            j.last_error_code AS "lastErrorCode"
     FROM knowledge_patches p
     JOIN submissions s ON s.id = p.submission_id
     LEFT JOIN git_sync_jobs j ON j.submission_id = s.id
     WHERE p.target_url = $1
       AND p.op = 'replace_page'
       AND p.status IN ('active', 'superseded')
       AND p.page_source <> ''
       AND s.status = 'approved'
     ORDER BY s.decided_at ASC, s.id ASC`,
    [targetUrl],
  );
  return rows.filter(
    (row) =>
      row.submissionId !== options?.excludeSubmissionId && row.lastErrorCode !== 'taken_down',
  );
}

function effectiveResolution(row: CandidateRow, options?: RebuildOptions): Resolution | null {
  if (options?.resolve && row.submissionId === options.resolve.submissionId) {
    return options.resolve.resolution;
  }
  return row.resolution;
}

function buildSignature(
  mainSource: string | null,
  rows: CandidateRow[],
  options?: RebuildOptions,
): string {
  return JSON.stringify({
    mainSha: mainSource ? sha256(mainSource) : null,
    rows: rows.map((row) => [
      row.patchId,
      row.version,
      row.status,
      row.syncedCommit,
      row.mergeCommitSha,
      row.commitSha,
      effectiveResolution(row, options),
    ]),
  });
}

async function isPageHidden(
  db: Sql,
  targetUrl: string,
  options?: RebuildOptions,
): Promise<boolean> {
  if (options?.ignoreHidden) return false;
  const rows = await db.query(
    "SELECT 1 FROM knowledge_patches WHERE target_url=$1 AND op='replace_page' AND status='active' AND page_source=''",
    [targetUrl],
  );
  return rows.length > 0;
}

export async function prepareRebuild(
  ctx: Context,
  pagePath: string,
  options?: RebuildOptions,
): Promise<(tx: Sql) => Promise<void>> {
  const targetUrl = normalized(pagePath);
  const docPath = docFileOf(pagePath);

  async function compute(db: Sql): Promise<RebuildPlan> {
    const root = ctx.env.contentRepoDir;
    if (!root) fail('not_configured');
    const baseRepo = localReader(root);
    const mainSource = await baseRepo.read(docPath);
    const candidates = await queryCandidates(db, targetUrl, options);
    const signature = buildSignature(mainSource, candidates, options);

    const contained: CandidateRow[] = [];
    const unmerged: CandidateRow[] = [];
    for (const row of candidates) {
      const commit = row.syncedCommit ?? row.mergeCommitSha ?? row.commitSha;
      if (commit && (await contains(root, commit, 'main'))) {
        contained.push(row);
      } else {
        unmerged.push(row);
      }
    }

    let repo = baseRepo;
    const surviving: { patchId: string; submissionId: string; pageSource: string }[] = [];
    const failed: CandidateRow[] = [];

    for (const row of unmerged) {
      const parsed = payloadSchemaByType[row.payload.type].safeParse(row.payload);
      if (!parsed.success) {
        failed.push(row);
        continue;
      }
      const payload = parsed.data;
      const resolution = effectiveResolution(row, options);
      try {
        let baseBody: string | null = null;
        if (payload.type === 'page_revision' || payload.type === 'quick_fix') {
          baseBody = splitPage(await original(ctx, payload)).body;
        }
        const files = await checkedMutation(
          {
            id: row.submissionId,
            payload,
            baseBody,
            resolution,
            approvedAt: new Date(row.decidedAt),
          },
          repo,
        );
        const md = files.find((file) => file.path === docPath);
        if (!md) throw new Error('Missing rendered page');
        repo = overlayReader(repo, new Map(files.map((file) => [file.path, file.content])));
        surviving.push({
          patchId: row.patchId,
          submissionId: row.submissionId,
          pageSource: md.content,
        });
      } catch {
        failed.push(row);
      }
    }

    const last = surviving.at(-1) ?? null;
    const chunks = last ? pageChunks(last.pageSource, pagePath) : [];
    return { signature, contained, unmerged, last, chunks, failed };
  }

  let precomputed = (await isPageHidden(ctx.db, targetUrl, options)) ? null : await compute(ctx.db);

  return async (tx: Sql) => {
    await pageLock(tx, pagePath);
    if (await isPageHidden(tx, targetUrl)) return;

    const root = ctx.env.contentRepoDir;
    if (!root) fail('not_configured');
    const currentMain = await localReader(root).read(docPath);
    const currentCandidates = await queryCandidates(tx, targetUrl, options);
    const currentSignature = buildSignature(currentMain, currentCandidates, options);

    if (!precomputed || precomputed.signature !== currentSignature) {
      precomputed = await compute(tx);
    }
    const plan = precomputed;

    for (const row of plan.contained) {
      if (row.status === 'active') {
        const nextStatus = row.syncedCommit ? 'retired' : 'superseded';
        await tx.query(
          `UPDATE knowledge_patches
           SET status=$2,retired_at=coalesce(retired_at,now()),version=version+1,updated_at=now()
           WHERE id=$1`,
          [row.patchId, nextStatus],
        );
        await audit(
          tx,
          null,
          nextStatus === 'retired' ? 'knowledge.retired' : 'knowledge.superseded',
          'knowledge_patch',
          row.patchId,
        );
      }
    }

    const supersedeIds = plan.unmerged
      .filter((row) => row.patchId !== plan.last?.patchId)
      .map((row) => row.patchId);
    if (supersedeIds.length > 0) {
      const transitioned = await tx.query<{ id: string }>(
        `UPDATE knowledge_patches
         SET status='superseded',
             retired_at=coalesce(retired_at,now()),
             version=CASE WHEN status='superseded' THEN version ELSE version+1 END,
             updated_at=now()
         WHERE id=ANY($1::uuid[]) AND status<>'superseded'
         RETURNING id`,
        [supersedeIds],
      );
      for (const row of transitioned) {
        await audit(tx, null, 'knowledge.superseded', 'knowledge_patch', row.id);
      }
    }

    if (plan.last) {
      const [activeRow] = await tx.query<{ version: number }>(
        `UPDATE knowledge_patches
         SET status='active',retired_at=null,page_source=$2,version=version+1,updated_at=now()
         WHERE id=$1
         RETURNING version`,
        [plan.last.patchId, plan.last.pageSource],
      );
      if (activeRow) {
        await storeChunks(tx, plan.last.patchId, activeRow.version, plan.chunks);
        await audit(tx, null, 'knowledge.rebuilt', 'knowledge_patch', plan.last.patchId);
      }
    }

    for (const row of plan.failed) {
      if (!row.jobId) continue;
      const [jobRow] = await tx.query<{
        id: string;
        status: string;
        last_error_code: string | null;
      }>('SELECT id,status,last_error_code FROM git_sync_jobs WHERE id=$1 FOR UPDATE', [row.jobId]);
      if (!jobRow || jobRow.status === 'synced' || jobRow.last_error_code === 'taken_down') {
        continue;
      }
      await tx.query(
        `UPDATE git_sync_jobs
         SET status='failed_terminal',
             last_error_code='base_conflict',
             last_error_message='页面基准已变更，自动合并存在冲突。',
             locked_by=null,
             locked_until=null,
             updated_at=now()
         WHERE id=$1`,
        [jobRow.id],
      );
      await tx.query(
        "UPDATE submissions SET git_sync_status='failed_terminal',updated_at=now() WHERE id=$1 AND status='approved'",
        [row.submissionId],
      );
      await audit(tx, null, 'git_sync.conflict', 'git_sync_job', jobRow.id, {
        submissionId: row.submissionId,
      });
    }
  };
}
