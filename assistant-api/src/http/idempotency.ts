import type { FastifyRequest } from 'fastify';
import type { Context } from '../context';
import type { Sql } from '../db/client';
import { sqlState } from '../db/tx';
import { sha256 } from '../lib/hmac';
import { fail } from './errors';

export async function idempotent<T>(
  ctx: Context,
  req: FastifyRequest,
  actorKey: string,
  status: number,
  fn: (tx: Sql) => Promise<T>,
  key?: string,
): Promise<T> {
  const k = key ?? req.headers['idempotency-key'];
  if (typeof k !== 'string' || k.length < 8 || k.length > 128)
    fail('validation_failed', '请提供有效的幂等键。');
  const route = req.method + ' ' + req.routeOptions.url;
  const hash = sha256(Buffer.concat([Buffer.from(req.url + '\n'), req.rawBody]));
  const values = [actorKey, route, k];
  try {
    return await ctx.db.tx(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO idempotency_keys(actor_key,route,key,request_sha256,expires_at)
        VALUES($1,$2,$3,$4,now()+interval '24 hours')
        ON CONFLICT(actor_key,route,key) DO UPDATE SET request_sha256=excluded.request_sha256,expires_at=excluded.expires_at,
          status='in_progress',created_at=now(),response_body=null,response_status=null
        WHERE idempotency_keys.expires_at<=now() RETURNING 1`,
        [...values, hash],
      );
      if (!inserted.length) {
        const [previous] = await tx.query<{
          request_sha256: string;
          status: string;
          response_body: T;
        }>(
          'SELECT request_sha256,status,response_body FROM idempotency_keys WHERE actor_key=$1 AND route=$2 AND key=$3',
          values,
        );
        if (!previous || previous.status !== 'completed') fail('request_in_progress');
        if (previous.request_sha256 !== hash) fail('idempotency_key_reused');
        return previous.response_body;
      }
      const value = await fn(tx);
      await tx.query(
        `UPDATE idempotency_keys SET status='completed',response_status=$4,response_body=$5::jsonb
                      WHERE actor_key=$1 AND route=$2 AND key=$3`,
        [...values, status, JSON.stringify(value)],
      );
      return value;
    });
  } catch (error) {
    if (sqlState(error) === '55P03') fail('request_in_progress');
    throw error;
  }
}
