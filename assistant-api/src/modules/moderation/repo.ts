import {
  uuidSchema,
  type AuthorOpenChangesItem,
  type MicroEditGroup,
  type PointReason,
  type QueueItem,
  type QueueSummaryCounts,
  type ReviewClaim,
  type queueQuerySchema,
} from '@scswiki/shared';
import type { z } from 'zod';
import { iso } from '../../content/actions';
import type { Sql } from '../../db/client';
import type { Resolution } from '../../db/schema';
import { fail } from '../../http/errors';
import { decodeCursor, encodeCursor } from '../../http/pagination';
import type { Sub } from '../submissions/repo';

type QueueRow = {
  id: string;
  type: QueueItem['type'];
  title: string;
  status: QueueItem['status'];
  submitted_at: Date;
  decided_at: Date | null;
  updated_at: Date;
  current_revision_no: number;
  awarded_points: number | null;
  submittedVia: NonNullable<QueueItem['submittedVia']>;
  cursorTime: string;
  claimed_by_user_id: string | null;
  claim_expires_at: Date | null;
  claimActive: boolean;
  isSelf: boolean;
  authorHandle: string;
  authorDisplayName: string;
  claimerDisplayName: string | null;
  attachmentCount: number;
};

async function loadQueueSummaryCounts(db: Sql, callerId: string): Promise<QueueSummaryCounts> {
  const [counts] = await db.query<QueueSummaryCounts>(
    `SELECT
       count(*) FILTER (
         WHERE s.status IN ('submitted', 'in_review')
           AND s.submitted_at IS NOT NULL
           AND (s.status = 'submitted' OR s.claim_expires_at <= now())
       )::int AS available,
       count(*) FILTER (
         WHERE s.status = 'in_review'
           AND s.claimed_by_user_id = $1
           AND s.claim_expires_at > now()
       )::int AS mine,
       count(*) FILTER (
         WHERE s.status IN ('submitted', 'in_review')
           AND s.submitted_at IS NOT NULL
       )::int AS "pendingTotal",
       count(*) FILTER (
         WHERE s.status = 'changes_requested'
           AND s.current_revision_no >= 1
           AND s.submitted_at IS NOT NULL
       )::int AS "changesRequested",
       count(*) FILTER (
         WHERE s.status IN ('approved', 'rejected', 'withdrawn')
           AND s.current_revision_no >= 1
           AND s.submitted_at IS NOT NULL
       )::int AS resolved
     FROM submissions s`,
    [callerId],
  );
  return (
    counts ?? {
      available: 0,
      mine: 0,
      pendingTotal: 0,
      changesRequested: 0,
      resolved: 0,
    }
  );
}

export async function listQueue(
  db: Sql,
  callerId: string,
  query: z.infer<typeof queueQuerySchema>,
): Promise<{ items: QueueItem[]; nextCursor: string | null; counts: QueueSummaryCounts }> {
  const cursor = decodeCursor(query.cursor);
  let cursorTime: string | null = null;
  let cursorId: string | null = null;
  if (cursor) {
    if (
      typeof cursor.key !== 'string' ||
      !Number.isFinite(Date.parse(cursor.key)) ||
      !uuidSchema.safeParse(cursor.id).success
    ) {
      fail('validation_failed');
    }
    cursorTime = cursor.key;
    cursorId = cursor.id;
  }

  const countsPromise = loadQueueSummaryCounts(db, callerId);

  if (query.status === 'draft') {
    return {
      items: [],
      nextCursor: null,
      counts: await countsPromise,
    };
  }

  let whereClause: string;
  let sortExpr: string;
  let ascending: boolean;

  if (query.status) {
    whereClause =
      's.status::text = $6 AND s.current_revision_no >= 1 AND s.submitted_at IS NOT NULL';
    if (query.status === 'submitted' || query.status === 'in_review') {
      sortExpr = 's.submitted_at';
      ascending = true;
    } else if (query.status === 'changes_requested') {
      sortExpr = 'coalesce(s.updated_at, s.submitted_at)';
      ascending = false;
    } else {
      sortExpr = 'coalesce(s.decided_at, s.updated_at, s.submitted_at)';
      ascending = false;
    }
  } else if (query.state === 'changes_requested') {
    whereClause =
      "s.status = 'changes_requested' AND s.current_revision_no >= 1 AND s.submitted_at IS NOT NULL";
    sortExpr = 'coalesce(s.updated_at, s.submitted_at)';
    ascending = false;
  } else if (query.state === 'resolved') {
    whereClause =
      "s.status IN ('approved', 'rejected', 'withdrawn') AND s.current_revision_no >= 1 AND s.submitted_at IS NOT NULL";
    sortExpr = 'coalesce(s.decided_at, s.updated_at, s.submitted_at)';
    ascending = false;
  } else {
    const claimClause =
      query.state === 'available'
        ? "(s.status = 'submitted' OR s.claim_expires_at <= now())"
        : query.state === 'mine'
          ? "(s.status = 'in_review' AND s.claimed_by_user_id = $1 AND s.claim_expires_at > now())"
          : 'TRUE';
    whereClause = `s.status IN ('submitted', 'in_review') AND s.submitted_at IS NOT NULL AND ${claimClause}`;
    sortExpr = 's.submitted_at';
    ascending = true;
  }

  const cursorCmp = ascending ? '>' : '<';
  const dir = ascending ? 'ASC' : 'DESC';
  const params: unknown[] = [callerId, query.type ?? null, cursorTime, cursorId, query.limit + 1];
  if (query.status) {
    params.push(query.status);
  }

  const [rows, counts] = await Promise.all([
    db.query<QueueRow>(
      `SELECT s.id,
              s.type,
              s.title,
              s.status,
              s.submitted_at,
              s.decided_at,
              s.updated_at,
              s.current_revision_no,
              s.awarded_points,
              s.submitted_via AS "submittedVia",
              (${sortExpr})::text AS "cursorTime",
              s.claimed_by_user_id,
              s.claim_expires_at,
              (s.status = 'in_review' AND s.claimed_by_user_id IS NOT NULL AND s.claim_expires_at > now()) AS "claimActive",
              (scs_effective_user(s.author_user_id) = scs_effective_user($1)) AS "isSelf",
              au.handle AS "authorHandle",
              au.display_name AS "authorDisplayName",
              cu.display_name AS "claimerDisplayName",
              (SELECT count(*)::int FROM submission_attachments sa WHERE sa.submission_id = s.id) AS "attachmentCount"
       FROM submissions s
       JOIN users au ON au.id = scs_effective_user(s.author_user_id)
       LEFT JOIN users cu ON cu.id = s.claimed_by_user_id
       WHERE ${whereClause}
         AND ($2::text IS NULL OR s.type::text = $2)
         AND ($3::timestamptz IS NULL OR (${sortExpr}, s.id) ${cursorCmp} ($3::timestamptz, $4::uuid))
       ORDER BY ${sortExpr} ${dir}, s.id ${dir}
       LIMIT $5`,
      params,
    ),
    countsPromise,
  ]);

  const slice = rows.slice(0, query.limit);
  const last = rows[query.limit - 1];
  const items: QueueItem[] = slice.map((row) => {
    const isPending = row.status === 'submitted' || row.status === 'in_review';
    const claim: ReviewClaim | null =
      row.claimActive && row.claim_expires_at && row.claimerDisplayName
        ? {
            reviewer: row.claimerDisplayName,
            expiresAt: iso(row.claim_expires_at),
            isMine: row.claimed_by_user_id === callerId,
          }
        : null;
    return {
      id: row.id,
      type: row.type,
      title: row.title,
      status: row.status,
      author: { handle: row.authorHandle, displayName: row.authorDisplayName },
      submittedAt: iso(row.submitted_at),
      submittedVia: row.submittedVia,
      currentRevisionNo: row.current_revision_no,
      awardedPoints: row.awarded_points,
      decidedAt: row.decided_at ? iso(row.decided_at) : null,
      updatedAt: iso(row.updated_at),
      claim,
      canClaim: isPending && !row.isSelf && claim === null,
      attachmentCount: row.attachmentCount,
    };
  });

  return {
    items,
    nextCursor: rows.length > query.limit ? encodeCursor(last.cursorTime, last.id) : null,
    counts,
  };
}

export async function loadMicroEditGroup(
  db: Sql,
  authorUserId: string,
  pagePath: string | null,
): Promise<MicroEditGroup | null> {
  if (!pagePath) return null;
  const [anchor] = await db.query<{ id: string }>(
    `SELECT a.id
     FROM contribution_ledger a
     JOIN submissions s ON s.id = a.submission_id
     WHERE a.kind = 'award'
       AND a.merged_into_ledger_id IS NULL
       AND a.reason_code IN ('quick_fix', 'page_revision')
       AND scs_effective_user(a.user_id) = scs_effective_user($1)
       AND s.page_path = $2
       AND a.created_at >= now() - interval '7 days'
       AND NOT EXISTS (
         SELECT 1 FROM contribution_ledger r WHERE r.reverses_ledger_id = a.id
       )
     ORDER BY a.created_at ASC, a.id ASC
     LIMIT 1`,
    [authorUserId, pagePath],
  );
  if (!anchor) return null;

  const groupRows = await db.query<{ reason: PointReason; points: number }>(
    `SELECT l.reason_code AS reason, l.delta_points AS points
     FROM contribution_ledger l
     WHERE l.kind = 'award'
       AND (l.id = $1 OR l.merged_into_ledger_id = $1)
       AND NOT EXISTS (
         SELECT 1 FROM contribution_ledger r WHERE r.reverses_ledger_id = l.id
       )
     ORDER BY l.created_at ASC, l.id ASC`,
    [anchor.id],
  );
  return {
    anchorLedgerId: anchor.id,
    reasons: groupRows.map((row) => row.reason),
    netPoints: groupRows.reduce((sum, row) => sum + row.points, 0),
  };
}

export async function loadAuthorSummary(db: Sql, authorUserId: string) {
  const [author] = await db.query<{
    handle: string;
    displayName: string;
    totalPoints: number;
    approvedCount: number;
  }>(
    `SELECT u.handle,
            u.display_name AS "displayName",
            coalesce((SELECT sum(points)::int FROM contribution_entries_effective WHERE user_id = u.id), 0) AS "totalPoints",
            (SELECT count(*)::int FROM submissions s WHERE scs_effective_user(s.author_user_id) = u.id AND s.status = 'approved') AS "approvedCount"
     FROM users u
     WHERE u.id = scs_effective_user($1)`,
    [authorUserId],
  );
  if (!author) fail('not_found');
  return author;
}

export async function loadAuthorOpenChangesRequested(
  db: Sql,
  authorUserId: string,
  excludeSubmissionId: string,
): Promise<AuthorOpenChangesItem[]> {
  const rows = await db.query<{
    id: string;
    type: AuthorOpenChangesItem['type'];
    title: string;
    currentRevisionNo: number;
    updatedAt: Date;
  }>(
    `SELECT s.id,
            s.type,
            s.title,
            s.current_revision_no AS "currentRevisionNo",
            s.updated_at AS "updatedAt"
     FROM submissions s
     WHERE scs_effective_user(s.author_user_id) = scs_effective_user($1)
       AND s.id <> $2
       AND s.status = 'changes_requested'
       AND s.current_revision_no >= 1
     ORDER BY s.updated_at DESC, s.id DESC
     LIMIT 10`,
    [authorUserId, excludeSubmissionId],
  );
  return rows.map((row) => ({
    ...row,
    updatedAt: iso(row.updatedAt),
  }));
}

export async function loadClaimInfo(
  db: Sql,
  sub: Sub,
  callerId: string,
): Promise<ReviewClaim | null> {
  if (sub.status !== 'in_review' || !sub.claimed_by_user_id || !sub.claim_expires_at) {
    return null;
  }
  const [row] = await db.query<{ reviewer: string; active: boolean }>(
    'SELECT u.display_name AS reviewer, ($2::timestamptz > now()) AS active FROM users u WHERE u.id = $1',
    [sub.claimed_by_user_id, sub.claim_expires_at],
  );
  if (!row?.active) return null;
  return {
    reviewer: row.reviewer,
    expiresAt: iso(sub.claim_expires_at),
    isMine: sub.claimed_by_user_id === callerId,
  };
}

export async function loadPreviousRevision(
  db: Sql,
  submissionId: string,
  currentRevisionNo: number,
) {
  if (currentRevisionNo <= 1) return null;
  const [row] = await db.query<{ revisionNo: number; payload: Record<string, unknown> }>(
    `SELECT revision_no AS "revisionNo", payload
     FROM submission_revisions
     WHERE submission_id = $1 AND revision_no = $2`,
    [submissionId, currentRevisionNo - 1],
  );
  return row ?? null;
}

export async function loadReviewHistory(db: Sql, submissionId: string) {
  const rows = await db.query<{
    action: 'claim' | 'release' | 'approve' | 'reject' | 'request_changes' | 'comment';
    revisionNo: number;
    reviewer: string;
    noteToAuthor: string | null;
    internalNote: string | null;
    createdAt: Date;
  }>(
    `SELECT r.action,
            r.revision_no AS "revisionNo",
            u.display_name AS reviewer,
            r.note_to_author AS "noteToAuthor",
            r.internal_note AS "internalNote",
            r.created_at AS "createdAt"
     FROM moderation_reviews r
     JOIN users u ON u.id = r.reviewer_user_id
     WHERE r.submission_id = $1
     ORDER BY r.created_at ASC, r.id ASC`,
    [submissionId],
  );
  return rows.map(({ internalNote, ...row }) => ({
    ...row,
    ...(internalNote ? { internalNote } : {}),
    createdAt: iso(row.createdAt),
  }));
}

export async function loadStoredResolution(db: Sql, submissionId: string) {
  const [jobRow] = await db.query<{ resolution: Resolution | null }>(
    'SELECT resolution FROM git_sync_jobs WHERE submission_id = $1',
    [submissionId],
  );
  const [reviewRow] = jobRow
    ? [jobRow]
    : await db.query<{ resolution: Resolution | null }>(
        "SELECT resolution FROM moderation_reviews WHERE submission_id = $1 AND action = 'approve' LIMIT 1",
        [submissionId],
      );
  const res = reviewRow?.resolution ?? null;
  if (!res) return null;
  if ('resolvedBody' in res) {
    return { resolvedBody: res.resolvedBody, againstSha256: res.againstSha256 };
  }
  return { resolvedQuote: res.resolvedQuote, resolvedReplacement: res.resolvedReplacement };
}

export function sanitizeTrailerName(raw: string, fallback: string): string {
  const cleaned = raw
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069<>:\r\n]+/g,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return cleaned || fallback;
}

export async function buildCreditTrailer(
  tx: Sql,
  creditMode: 'public' | 'anonymous',
  authorUserId: string,
): Promise<string> {
  if (creditMode === 'anonymous') {
    return 'SCS-Contributor: anonymous';
  }
  const [author] = await tx.query<{
    id: string;
    handle: string;
    display_name: string;
    git_attribution: 'alias' | 'github';
  }>(
    'SELECT id, handle, display_name, git_attribution FROM users WHERE id = scs_effective_user($1)',
    [authorUserId],
  );
  if (!author) fail('not_found');

  if (author.git_attribution === 'github') {
    const [github] = await tx.query<{ provider_subject: string; display_name: string | null }>(
      `SELECT provider_subject, display_name
       FROM user_identities
       WHERE user_id = $1 AND provider = 'github'
       ORDER BY linked_at ASC
       LIMIT 1`,
      [author.id],
    );
    if (github && /^\d+$/.test(github.provider_subject) && github.display_name) {
      const login = sanitizeTrailerName(github.display_name, '');
      if (login && /^[A-Za-z0-9-]+$/.test(login)) {
        return `Co-authored-by: ${login} <${github.provider_subject}+${login}@users.noreply.github.com>`;
      }
    }
  }

  const displayName = sanitizeTrailerName(author.display_name, author.handle);
  return `Co-authored-by: ${displayName} <${author.handle}@users.noreply.scswiki.com>`;
}
