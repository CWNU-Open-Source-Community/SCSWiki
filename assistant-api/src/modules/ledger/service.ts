import type { FastifyRequest } from 'fastify';
import type { Sql } from '../../db/client';
import { fail } from '../../http/errors';
import { audit } from '../auth/repo';
import { entry } from './repo';

async function ensureTarget(tx: Sql, userId: string, admin: string) {
  const [target] = await tx.query<{ id: string; status: string }>(
    `SELECT id,status FROM users
    WHERE id=scs_effective_user($1) FOR UPDATE`,
    [userId],
  );
  if (!target || target.status === 'merged') fail('user_not_found');
  if (target.id === admin) fail('self_award_forbidden');
  return target;
}

async function report(tx: Sql, req: FastifyRequest, id: string, admin: string) {
  const row = await entry(tx, id);
  await tx.query(
    `INSERT INTO notifications(user_id,kind,dedupe_key,payload)
    VALUES($1,'points.adjusted',$2,$3)`,
    [
      row.userId,
      'points.adjusted:' + id,
      JSON.stringify({ ledgerId: id, points: row.points, semester: row.semester, note: row.note }),
    ],
  );
  await audit(tx, admin, req, 'ledger.' + row.kind, 'contribution_ledger', id, {
    userId: row.userId,
    points: row.points,
  });
  return { entry: row };
}

export async function adjust(
  tx: Sql,
  req: FastifyRequest,
  admin: string,
  userId: string,
  points: number,
  note: string,
  semester: string,
) {
  const target = await ensureTarget(tx, userId, admin);
  if (target.status === 'deleted') fail('user_not_found');
  const [{ id }] = await tx.query<{ id: string }>(
    `INSERT INTO contribution_ledger
    (user_id,kind,delta_points,semester_key,reviewer_id,note)
    VALUES($1,'adjustment',$2,$3,$4,$5) RETURNING id`,
    [target.id, points, semester, admin, note],
  );
  return report(tx, req, id, admin);
}

export async function reverse(
  tx: Sql,
  req: FastifyRequest,
  admin: string,
  originalId: string,
  note: string,
) {
  const [original] = await tx.query<{ user_id: string; kind: string; delta_points: number }>(
    'SELECT user_id,kind,delta_points FROM contribution_ledger WHERE id=$1',
    [originalId],
  );
  if (!original) fail('not_found');
  await ensureTarget(tx, original.user_id, admin);
  if (original.kind === 'reversal') fail('cannot_reverse_reversal');
  if (!original.delta_points) fail('nothing_to_reverse');
  // The immutable row retains the original owner even when points now roll up to a survivor.
  const [insert] = await tx.query<{ id: string }>(
    `INSERT INTO contribution_ledger
    (user_id,kind,delta_points,semester_key,submission_id,git_claim_id,reverses_ledger_id,reviewer_id,note)
    SELECT user_id,'reversal',-delta_points,semester_key,submission_id,git_claim_id,id,$2,$3
    FROM contribution_ledger WHERE id=$1 ON CONFLICT DO NOTHING RETURNING id`,
    [originalId, admin, note],
  );
  if (!insert) fail('already_reversed');
  return report(tx, req, insert.id, admin);
}
