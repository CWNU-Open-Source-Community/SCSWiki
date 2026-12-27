import type { Sql } from '../../db/client';
import { recent } from '../auth/repo';

export async function inbox(
  db: Sql,
  userId: string,
  query: { limit: number; cursor?: string; unread?: string },
) {
  const page = await recent(
    db,
    `SELECT id,kind,payload,read_at AS "readAt",created_at AS "createdAt"
      FROM notifications WHERE user_id=$1 AND ($2::boolean=false OR read_at IS NULL)`,
    [userId, query.unread === 'true'],
    query,
    'created_at',
    'id',
  );
  const [{ count }] = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM notifications WHERE user_id=$1 AND read_at IS NULL',
    [userId],
  );
  return { ...page, unreadCount: count };
}

export async function markRead(db: Sql, userId: string, ids: string[] | null) {
  const rows = await db.query(
    `UPDATE notifications SET read_at=now()
    WHERE user_id=$1 AND read_at IS NULL AND ($2::uuid[] IS NULL OR id=ANY($2::uuid[])) RETURNING id`,
    [userId, ids],
  );
  return { updated: rows.length };
}
