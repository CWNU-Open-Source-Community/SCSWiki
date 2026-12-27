import type { FastifyRequest } from 'fastify';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { audit, revoke, revokeTokens } from './repo';
import { readTicket } from './service';

async function reviewConflict(tx: Sql, source: string, target: string) {
  // Project both ends onto their current owners, including past merges.
  const rows = await tx.query(
    `WITH relations(author,reviewer) AS (
      SELECT author_user_id,decided_by_user_id FROM submissions
      UNION ALL SELECT author_user_id,claimed_by_user_id FROM submissions
      UNION ALL SELECT s.author_user_id,r.reviewer_user_id FROM moderation_reviews r
                JOIN submissions s ON s.id=r.submission_id
      UNION ALL SELECT user_id,reviewer_id FROM contribution_ledger
      UNION ALL SELECT user_id,decided_by_user_id FROM git_identity_claims
    ) SELECT 1 FROM relations r
      JOIN users a ON a.id=r.author JOIN users b ON b.id=r.reviewer
      WHERE (coalesce(a.merged_into_user_id,a.id), coalesce(b.merged_into_user_id,b.id))
       IN (($1::uuid,$2::uuid),($2::uuid,$1::uuid)) LIMIT 1`,
    [source, target],
  );
  return rows.length > 0;
}

export async function mergeAccounts(tx: Sql, req: FastifyRequest, target: string) {
  const ticket = await readTicket(tx, req, 'merge');
  const source = ticket.source_user_id;
  if (!source || ticket.target_user_id !== target) fail('ticket_expired');
  const users = await tx.query<{ id: string; role: string; status: string }>(
    `SELECT id,role,status FROM users
      WHERE id IN($1,$2) ORDER BY id FOR UPDATE`,
    [source, target],
  );
  await readTicket(tx, req, 'merge', true);
  if (users.length !== 2 || users.some((row) => row.status !== 'active')) fail('account_suspended');
  if (users.find((u) => u.id === source)?.role !== 'student') fail('merge_role_conflict');
  const identity = await tx.query(
    `SELECT id FROM user_identities WHERE user_id=$1 AND provider=$2
    AND provider_subject=$3 AND linked_at<=(SELECT created_at FROM identity_tickets WHERE id=$4)`,
    [source, ticket.provider, ticket.provider_subject, ticket.id],
  );
  if (!identity.length) fail('ticket_expired');
  if (await reviewConflict(tx, source, target)) fail('merge_review_conflict');

  const move = async (table: string, column = 'user_id') =>
    (
      await tx.query(`UPDATE ${table} SET ${column}=$1 WHERE ${column}=$2 RETURNING id`, [
        target,
        source,
      ])
    ).length;
  await tx.query('UPDATE identity_tickets SET consumed_at=now() WHERE id=$1', [ticket.id]);
  const identities = await move('user_identities');
  const submissions = await move('submissions', 'author_user_id');
  await tx.query('SELECT id FROM attachments WHERE uploader_user_id=$1 ORDER BY id FOR UPDATE', [
    source,
  ]);
  await move('attachments', 'uploader_user_id');
  const qqBindings = await move('qq_bindings');
  // A duplicate *pending* request has no ledger entries. Keep the survivor's request.
  await tx.query(
    `DELETE FROM git_identity_claims a USING git_identity_claims b WHERE a.git_author_id=b.git_author_id
    AND a.status='pending' AND b.status='pending' AND a.user_id=$1 AND b.user_id=$2`,
    [source, target],
  );
  const gitClaims = await move('git_identity_claims');
  await move('notifications');
  await move('page_contributors');

  await revoke(tx, source, 'merged');
  await revokeTokens(tx, source, 'merged');
  await tx.query(
    "UPDATE email_otps SET status='superseded' WHERE user_id=$1 AND status='pending'",
    [source],
  );
  await tx.query(
    'UPDATE qq_bind_codes SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL',
    [source],
  );
  await tx.query(
    `UPDATE users SET status='merged',merged_into_user_id=$1,
    password_hash=NULL,password_updated_at=NULL,updated_at=now() WHERE id=$2 OR merged_into_user_id=$2`,
    [target, source],
  );
  const [{ points }] = await tx.query<{ points: number }>(
    'SELECT coalesce(sum(points),0)::int AS points FROM contribution_entries_effective WHERE user_id=$1',
    [target],
  );
  const moved = { identities, submissions, qqBindings, gitClaims };
  await audit(tx, target, req, 'user.merge', 'user', source, { survivorUserId: target, moved });
  return { survivorUserId: target, mergedUserId: source, moved, totalPoints: points };
}
