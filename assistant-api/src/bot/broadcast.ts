import type { Context } from '../context';
import type { Sql } from '../db/client';
import { limit } from '../http/rate-limit';
import { open } from '../lib/crypto-box';
import {
  QqDeliveryExpired,
  sendQqProactiveGroup,
  type QqSmartPayload,
  type QqDeliveryResult,
} from '../integrations/qq-official';

const eligible = `g.proactive_enabled AND g.status='active' AND c.status='active'
  AND c.kind='qq_official' AND c.qq_app_secret_enc IS NOT NULL`;

export async function queueGroups(tx: Sql, key: string, groupIds?: string[]) {
  const targets = await tx.query<{ id: string }>(
    `SELECT g.id FROM bot_groups g JOIN bot_clients c ON c.id=g.bot_client_id
     WHERE ${eligible} AND ($1::uuid[] IS NULL OR g.id=ANY($1)) ORDER BY g.id`,
    [groupIds ?? null],
  );
  const ids = targets.map((t) => t.id);
  if (ids.length)
    await tx.query(
      `INSERT INTO bot_broadcast_deliveries (broadcast_key, group_id)
     SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
      [key, ids],
    );
  return ids;
}

type Target = { clientId: string; openId: string; appId: string; encrypted: string };

async function deliverOne(
  ctx: Context,
  key: string,
  groupId: string,
  payload: QqSmartPayload,
  canSend?: () => boolean,
) {
  // Commit the claim before the HTTP side effect. Only pending rows can be claimed.
  // QQ offers no idempotency token for proactive messages. A crash after this point
  // leaves an uncertain delivery that must never be retried automatically.
  const [target] = await ctx.db.query<Target>(
    `UPDATE bot_broadcast_deliveries d SET status='sending'
     FROM bot_groups g JOIN bot_clients c ON c.id=g.bot_client_id
     WHERE d.broadcast_key=$1 AND d.group_id=$2 AND d.status='pending'
       AND g.id=d.group_id AND ${eligible}
     RETURNING c.id AS "clientId",g.external_group_id AS "openId",
       c.qq_app_id AS "appId",c.qq_app_secret_enc AS encrypted`,
    [key, groupId],
  );
  if (!target) {
    await ctx.db.query(
      `UPDATE bot_broadcast_deliveries SET status='skipped'
      WHERE broadcast_key=$1 AND group_id=$2 AND status='pending'`,
      [key, groupId],
    );
    return 'skipped';
  }
  let delivery: QqDeliveryResult | undefined;
  let status: 'failed' | 'sent' | 'unknown' | 'skipped' = 'failed';
  try {
    const secret = open(
      ctx.env,
      target.encrypted,
      `bot_clients:${target.clientId}:qq_app_secret_enc`,
    );
    await limit(ctx, 'qq.proactive.group', groupId, 20, 60);
    await limit(ctx, 'qq.proactive.daily', groupId, 1000, 86400);
    status = 'unknown';
    delivery = await sendQqProactiveGroup(
      target.appId,
      secret,
      target.openId,
      {
        ...payload,
        botClientId: target.clientId,
      },
      canSend,
    );
    status = delivery.code === 0 ? 'sent' : 'failed';
  } catch (error) {
    if (error instanceof QqDeliveryExpired) status = 'skipped';
    // Never log an openid, credential or provider response. Keep processing other groups.
  }
  await ctx.db.tx(async (tx) => {
    await tx.query(
      `UPDATE bot_broadcast_deliveries SET status=$3,tier=$4,fallback_code=$5,code=$6
       WHERE broadcast_key=$1 AND group_id=$2 AND status='sending'`,
      [key, groupId, status, delivery?.tier, delivery?.fallbackCode, delivery?.code],
    );
    if (delivery?.code === 40034105) {
      const changed = await tx.query(
        `UPDATE bot_groups SET proactive_enabled=false
        WHERE id=$1 AND proactive_enabled RETURNING id`,
        [groupId],
      );
      if (changed.length)
        await tx.query(
          `INSERT INTO audit_logs(actor_type,actor_bot_client_id,action,entity_type,entity_id,"before","after")
        VALUES ('bot',$1,'bot_group.push_disabled','bot_group',$2,'{"proactiveEnabled":true}','{"proactiveEnabled":false,"code":40034105}')`,
          [target.clientId, groupId],
        );
    }
  });
  return status === 'unknown' ? 'failed' : status;
}

export async function deliverBroadcast(
  ctx: Context,
  key: string,
  ids: string[],
  payload: QqSmartPayload,
  canSend?: () => boolean,
) {
  const result = { sent: 0, failed: 0, skipped: 0 };
  for (const id of ids) {
    if (canSend && !canSend()) break;
    const outcome = await deliverOne(ctx, key, id, payload, canSend);
    result[outcome]++;
  }
  return result;
}

// Serialize aggregate updates for simultaneous manual requests with overlapping subsets.
export async function finishBroadcast(
  tx: Sql,
  key: string,
  override?: 'skipped_no_updates' | 'expired',
) {
  await tx.query('SELECT key FROM bot_broadcasts WHERE key=$1 FOR UPDATE', [key]);
  const [counts] = await tx.query<{ sent: number; failed: number; pending: number }>(
    `
    SELECT count(*) FILTER (WHERE status='sent')::int sent,
      count(*) FILTER (WHERE status IN ('failed','unknown'))::int failed,
      count(*) FILTER (WHERE status IN ('pending','sending'))::int pending
    FROM bot_broadcast_deliveries WHERE broadcast_key=$1`,
    [key],
  );
  const { sent, failed, pending } = counts;
  const status =
    override ??
    (pending
      ? 'pending'
      : failed
        ? sent
          ? 'partial'
          : 'failed'
        : sent
          ? 'sent'
          : 'skipped_no_groups');
  await tx.query('UPDATE bot_broadcasts SET status=$2,sent=$3,failed=$4 WHERE key=$1', [
    key,
    status,
    sent,
    failed,
  ]);
  return { status, sent, failed };
}
