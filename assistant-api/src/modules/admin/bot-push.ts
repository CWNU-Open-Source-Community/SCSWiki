import {
  ROUTES,
  botBroadcastRequestSchema,
  botGroupsQuerySchema,
  updateBotPushGroupSchema,
  uuidSchema,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deliverBroadcast, finishBroadcast, queueGroups } from '../../bot/broadcast';
import { announcement } from '../../bot/proactive-card';
import type { Context } from '../../context';
import { fail } from '../../http/errors';
import { guard } from '../../http/guards';
import { sha256 } from '../../lib/hmac';
import { audit } from '../auth/repo';
import { page } from './repo';

const qqGroup = `g.bot_client_id IN (SELECT id FROM bot_clients WHERE kind='qq_official')`;
const fields = `g.id,CASE WHEN length(g.external_group_id)>8 THEN left(g.external_group_id,8)||'...' ELSE '***' END AS "externalGroupIdMasked",
  g.display_name AS "displayName",g.status,g.proactive_enabled AS "proactiveEnabled",
  g.submission_notify_enabled AS "submissionNotifyEnabled",
  g.last_seen_at AS "lastSeenAt",g.created_at AS "createdAt"`;

export function registerBotPush(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.adminBotGroups, async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const query = botGroupsQuerySchema.parse(req.query);
    return ctx.db.tx(async (tx) => {
      const groups = await page(
        tx,
        query,
        fields,
        'FROM bot_groups g JOIN bot_clients c ON c.id=g.bot_client_id',
        { 'c.kind': 'qq_official' },
        'g.last_seen_at',
        'g.id',
      );
      await audit(tx, userId, req, 'bot_group.list', 'bot_group', 'qq_official', {
        count: groups.items.length,
      });
      return groups;
    });
  });
  app.patch(ROUTES.adminBotGroupPush(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'reviewer');
    const { id } = z.object({ id: uuidSchema }).parse(req.params);
    const input = updateBotPushGroupSchema.parse(req.body);
    return ctx.db.tx(async (tx) => {
      const [before] = await tx.query(
        `SELECT display_name AS "displayName",proactive_enabled AS "proactiveEnabled",
        submission_notify_enabled AS "submissionNotifyEnabled"
        FROM bot_groups g WHERE g.id=$1 AND ${qqGroup} FOR UPDATE`,
        [id],
      );
      if (!before) fail('not_found');
      const [group] = await tx.query(
        `UPDATE bot_groups g
        SET proactive_enabled=coalesce($2,proactive_enabled),
            submission_notify_enabled=coalesce($3,submission_notify_enabled),
            display_name=coalesce($4,display_name)
        WHERE g.id=$1 RETURNING ${fields}`,
        [id, input.proactiveEnabled, input.submissionNotifyEnabled, input.displayName],
      );
      await audit(
        tx,
        userId,
        req,
        'bot_group.update',
        'bot_group',
        id,
        { ...before, ...input },
        before,
      );
      return { group };
    });
  });
  app.post(ROUTES.adminBotBroadcast, async (req) => {
    const { userId } = await guard(ctx, req, 'admin');
    const input = botBroadcastRequestSchema.parse(req.body);
    const { idempotencyKey, groupIds, ...content } = input;
    const key = 'manual:' + idempotencyKey;
    const hash = sha256(JSON.stringify(content));
    const payload = announcement(input);
    const ids = await ctx.db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO bot_broadcasts(key,content_hash) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [key, hash],
      );
      const [existing] = await tx.query<{ content_hash: string }>(
        'SELECT content_hash FROM bot_broadcasts WHERE key=$1 FOR UPDATE',
        [key],
      );
      if (existing.content_hash !== hash) fail('idempotency_key_reused');
      const ids = await queueGroups(tx, key, groupIds);
      await audit(tx, userId, req, 'bot_broadcast.requested', 'bot_broadcast', key, {
        ...content,
        groupIds: ids,
      });
      return ids;
    });
    const result = await deliverBroadcast(ctx, key, ids, payload);
    await ctx.db.tx(async (tx) => {
      await finishBroadcast(tx, key);
      await audit(tx, userId, req, 'bot_broadcast.completed', 'bot_broadcast', key, result);
    });
    return result;
  });
}
