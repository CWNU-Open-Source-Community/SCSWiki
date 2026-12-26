import { uuidSchema } from '@scswiki/shared';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { Sql } from '../db/client';
import type { Context } from '../context';
import { fail } from '../http/errors';
import { idempotent } from '../http/idempotency';
import { decodeCursor } from '../http/pagination';

export const paramId = (req: FastifyRequest) => z.object({ id: uuidSchema }).parse(req.params).id;
export const iso = (v: Date | string) => new Date(v).toISOString();
export function timeCursor(input?: string) {
  const cursor = decodeCursor(input);
  if (cursor) {
    z.string().datetime().parse(cursor.key);
    uuidSchema.parse(cursor.id);
  }
  return [cursor?.key ?? null, cursor?.id ?? null];
}
export async function audit(
  tx: Sql,
  user: string | null,
  action: string,
  entity: string,
  id: string,
  after?: Record<string, unknown>,
  request?: string,
) {
  await tx.query(
    `INSERT INTO audit_logs(actor_type,actor_user_id,actor_label,action,entity_type,entity_id,after,request_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      user ? 'user' : 'system',
      user,
      user ? null : 'worker',
      action,
      entity,
      id,
      after ? JSON.stringify(after) : null,
      request ?? null,
    ],
  );
}
export async function job(tx: Sql, topic: string, payload: Record<string, string>, suffix = '') {
  const key = topic + ':' + Object.values(payload).join(':') + suffix;
  await tx.query(
    `INSERT INTO outbox_jobs(topic,dedupe_key,payload) VALUES($1,$2,$3) ON CONFLICT(dedupe_key) DO NOTHING`,
    [topic, key, JSON.stringify(payload)],
  );
}

// Expensive rendering and storage calls must precede the write transaction, but
// a replay must still work after the submission has already changed state.
export async function prepared<T>(
  ctx: Context,
  req: FastifyRequest,
  user: string,
  status: number,
  prepare: () => Promise<(tx: Sql) => Promise<T>>,
) {
  const actor = 'user:' + user;
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) fail('validation_failed');
  const cached = async () =>
    (
      await ctx.db.query(
        `SELECT 1 FROM idempotency_keys WHERE actor_key=$1 AND route=$2 AND key=$3 AND expires_at>now()`,
        [actor, req.method + ' ' + req.routeOptions.url, key],
      )
    ).length > 0;
  const replay = () =>
    idempotent<T>(ctx, req, actor, status, async () => fail('request_in_progress'));
  if (await cached()) return replay();
  let write: (tx: Sql) => Promise<T>;
  try {
    write = await prepare();
  } catch (error) {
    if (await cached()) return replay();
    throw error;
  }
  return idempotent(ctx, req, actor, status, write);
}
