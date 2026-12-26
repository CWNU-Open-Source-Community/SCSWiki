import type { LedgerEntry } from '@scswiki/shared';
import type { Sql } from '../../db/client';
import { recent } from '../auth/repo';
import { fail } from '../../http/errors';

const fields = `e.id,e.kind,e.points,e.reason_code AS "pointReason",e.semester_key AS semester,
   e.submission_id AS "submissionId",s.title,e.merged_into_ledger_id AS "mergedIntoLedgerId",
   l.note,e.created_at AS "createdAt"`;
const joins = `FROM contribution_entries_effective e JOIN contribution_ledger l ON l.id=e.id
   LEFT JOIN submissions s ON s.id=e.submission_id`;

export async function entries(
  db: Sql,
  page: { limit: number; cursor?: string; semester?: string; userId?: string },
  owner?: string,
) {
  return recent<LedgerEntry>(
    db,
    `SELECT ${fields}${owner ? '' : ',e.user_id AS "userId"'} ${joins}
    WHERE ($1::uuid IS NULL OR e.user_id=$1) AND ($2::text IS NULL OR e.semester_key=$2)`,
    [owner ?? page.userId ?? null, page.semester ?? null],
    page,
    'e.created_at',
    'e.id',
  );
}

export async function entry(db: Sql, id: string) {
  const [row] = await db.query<LedgerEntry & { userId: string }>(
    `SELECT ${fields},e.user_id AS "userId" ${joins} WHERE e.id=$1`,
    [id],
  );
  if (!row) fail('not_found');
  return row;
}

export async function totals(db: Sql, userId: string) {
  const bySemester = await db.query<{ semester: string; points: number }>(
    `SELECT semester_key AS semester,sum(points)::int AS points
    FROM contribution_entries_effective WHERE user_id=$1 GROUP BY semester_key
    ORDER BY left(semester_key,4) DESC,semester_key ASC`,
    [userId],
  );
  return { bySemester, totalPoints: bySemester.reduce((total, row) => total + row.points, 0) };
}
