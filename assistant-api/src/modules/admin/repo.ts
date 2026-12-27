import { type GitSyncJob, type SubmissionPayload, uuidSchema } from '@scswiki/shared';
import type { Sql } from '../../db/client';
import type { Resolution } from '../../db/schema';
import { fail } from '../../http/errors';
import { decodeCursor, encodeCursor } from '../../http/pagination';

export const syncColumns = `j.id, j.submission_id AS "submissionId",s.title,j.status,
  j.batch_id AS "batchId",b.branch,b.pr_number AS "prNumber",b.pr_url AS "prUrl",
  j.attempts,j.next_attempt_at AS "nextAttemptAt",j.last_error_code AS "lastErrorCode",
  j.last_error_message AS "lastErrorMessage",j.updated_at AS "updatedAt"`;
export const syncFrom = `FROM git_sync_jobs j JOIN submissions s ON s.id=j.submission_id
 LEFT JOIN git_sync_batches b ON b.id=j.batch_id`;
export const jobColumns = `id,topic,status,attempts,last_error AS "lastError",created_at AS "createdAt"`;

export type SyncRow = Omit<GitSyncJob, 'updatedAt' | 'nextAttemptAt'> & {
  updatedAt: Date;
  nextAttemptAt: Date;
};
export async function syncDetail(db: Sql, id: string) {
  const [row] = await db.query<
    SyncRow & { payload: SubmissionPayload; pagePath: string; resolution: Resolution | null }
  >(
    `SELECT ${syncColumns},s.payload,s.page_path AS "pagePath",j.resolution ${syncFrom} WHERE j.id=$1`,
    [id],
  );
  if (!row) fail('not_found');
  const { payload, pagePath, resolution, ...job } = row;
  return { payload, pagePath, resolution, job };
}

// Sort by the precise PG timestamps, preserving microseconds in the cursor.
export async function page(
  db: Sql,
  query: { cursor?: string; limit: number },
  columns: string,
  from: string,
  conditions: Record<string, string | undefined>,
  time: string,
  idColumn: string,
  numeric = false,
) {
  const args: unknown[] = [];
  const where: string[] = [];
  for (const [column, value] of Object.entries(conditions)) {
    if (value !== undefined) where.push(column + '=$' + args.push(value));
  }
  const cursor = decodeCursor(query.cursor);
  if (cursor) {
    if (
      typeof cursor.key !== 'string' ||
      !Number.isFinite(Date.parse(cursor.key)) ||
      !(numeric ? /^[1-9]\d{0,17}$/.test(cursor.id) : uuidSchema.safeParse(cursor.id).success)
    )
      fail('validation_failed');
    where.push(
      `(${time},${idColumn}) < ($${args.push(cursor.key)}::timestamptz,$${args.push(cursor.id)}::${numeric ? 'bigint' : 'uuid'})`,
    );
  }
  const rows = await db.query<{ cursorTime: string; cursorId: string } & Record<string, unknown>>(
    `SELECT ${columns},${time}::text AS "cursorTime",${idColumn}::text AS "cursorId" ${from}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${time} DESC,${idColumn} DESC LIMIT $${args.push(query.limit + 1)}`,
    args,
  );
  const last = rows[query.limit - 1];
  return {
    items: rows.slice(0, query.limit).map(({ cursorTime, cursorId, ...row }) => row),
    nextCursor: rows.length > query.limit ? encodeCursor(last.cursorTime, last.cursorId) : null,
  };
}
export async function audit(
  tx: Sql,
  userId: string,
  requestId: string,
  action: string,
  type: string,
  id: string,
) {
  await tx.query(
    `INSERT INTO audit_logs(actor_type,actor_user_id,request_id,action,entity_type,entity_id)
    VALUES('user',$1,$2,$3,$4,$5)`,
    [userId, requestId, action, type, id],
  );
}
