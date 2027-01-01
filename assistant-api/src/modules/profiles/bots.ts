import { randomInt, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import {
  ROUTES,
  botGroupsQuerySchema,
  createBotClientRequestSchema,
  pageQuery,
  rotateBotSecretRequestSchema,
  updateBotClientRequestSchema,
  updateBotGroupRequestSchema,
  uuidSchema,
  type BotClient,
} from '@scswiki/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { invalidateClients } from '../../bot/auth';
import type { Context } from '../../context';
import type { Sql } from '../../db/client';
import { sqlState } from '../../db/tx';
import { fail } from '../../http/errors';
import { guard } from '../../http/guards';
import { open, seal } from '../../lib/crypto-box';
import { assertPublicUrl } from '../../lib/ssrf-guard';
import { audit, randomToken, recent } from '../auth/repo';

const idParam = z.object({ id: uuidSchema });
// Explicit projections prevent encrypted credentials appearing in a response or audit.
const clientFields = `id,key_id AS "keyId",name,kind,status,output_mode AS "outputMode",scopes,
   previous_secret_expires_at AS "previousSecretExpiresAt",ip_allowlist AS "ipAllowlist",
   webhook_url AS "webhookUrl",qq_app_id AS "qqAppId",last_used_at AS "lastUsedAt",
   created_at AS "createdAt",updated_at AS "updatedAt"`;
const groupFields = `id,external_group_id AS "externalGroupId",display_name AS "displayName",status,
   ask_per_minute AS "askPerMinute",ask_per_day AS "askPerDay",proactive_enabled AS "proactiveEnabled",
   submission_notify_enabled AS "submissionNotifyEnabled",review_notify_enabled AS "reviewNotifyEnabled",
   last_seen_at AS "lastSeenAt",created_at AS "createdAt"`;
function encrypt(ctx: Context, id: string, column: string, value?: string) {
  return value ? seal(ctx.env, value, `bot_clients:${id}:${column}`) : null;
}
async function validate(input: { ipAllowlist?: string[]; webhookUrl?: string }) {
  for (const cidr of input.ipAllowlist ?? []) {
    const [host, bits, ...rest] = cidr.split('/');
    const ip = isIP(host);
    if (
      !ip ||
      rest.length ||
      (bits !== undefined && (!/^\d{1,3}$/.test(bits) || Number(bits) > (ip === 4 ? 32 : 128)))
    ) {
      fail('validation_failed', '请填写合法的 IP 地址或 CIDR。');
    }
  }
  if (input.webhookUrl) await assertPublicUrl(input.webhookUrl);
}
async function changeClient(ctx: Context, work: (tx: Sql) => Promise<BotClient>) {
  try {
    const client = await ctx.db.tx(work);
    invalidateClients(ctx);
    return client;
  } catch (error) {
    if (sqlState(error) === '23505') fail('qq_app_in_use');
    throw error;
  }
}

export function registerBotClients(app: FastifyInstance, ctx: Context) {
  app.get(ROUTES.adminBotClients, async (req) => {
    await guard(ctx, req, 'admin');
    return recent<BotClient>(
      ctx.db,
      `SELECT ${clientFields} FROM bot_clients WHERE true`,
      [],
      z.object(pageQuery).parse(req.query),
      'created_at',
      'id',
    );
  });
  app.post(ROUTES.adminBotClients, async (req, reply) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const input = createBotClientRequestSchema.parse(req.body);
    await validate(input);
    const id = randomUUID(),
      keyId =
        'bk_' +
        Array.from({ length: 12 }, () => randomInt(36).toString(36))
          .join('')
          .toUpperCase();
    const secret = randomToken(),
      webhookSecret = input.webhookUrl ? randomToken() : undefined;
    const client = await changeClient(ctx, async (tx) => {
      const [created] = await tx.query<BotClient>(
        `INSERT INTO bot_clients
        (id,key_id,name,kind,output_mode,scopes,secret_enc,ip_allowlist,webhook_url,webhook_secret_enc,
          qq_app_id,qq_app_secret_enc,created_by_user_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING ${clientFields}`,
        [
          id,
          keyId,
          input.name,
          input.kind,
          input.outputMode,
          input.scopes,
          encrypt(ctx, id, 'secret_enc', secret),
          input.ipAllowlist ?? [],
          input.webhookUrl ?? null,
          encrypt(ctx, id, 'webhook_secret_enc', webhookSecret),
          input.qqAppId ?? null,
          encrypt(ctx, id, 'qq_app_secret_enc', input.qqAppSecret),
          userId,
        ],
      );
      await audit(tx, userId, req, 'bot_client.create', 'bot_client', id, { kind: input.kind });
      return created;
    });
    return reply.code(201).send({ client, secret, webhookSecret });
  });
  app.patch(ROUTES.adminBotClient(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const { id } = idParam.parse(req.params);
    const q = updateBotClientRequestSchema.parse(req.body);
    await validate(q);
    const client = await changeClient(ctx, async (tx) => {
      const [previous] = await tx.query<{ kind: string }>(
        'SELECT kind FROM bot_clients WHERE id=$1 FOR UPDATE',
        [id],
      );
      if (!previous) fail('not_found');
      if (previous.kind === 'qq_official' && q.outputMode === 'standard')
        fail('validation_failed', 'QQ 官方机器人只能使用安全输出模式。');
      const [updated] = await tx.query<BotClient>(
        `UPDATE bot_clients SET name=coalesce($2,name),
        status=coalesce($3,status),output_mode=coalesce($4,output_mode),scopes=coalesce($5,scopes),
        ip_allowlist=coalesce($6,ip_allowlist),webhook_url=coalesce($7,webhook_url),
        webhook_secret_enc=coalesce(webhook_secret_enc,$8),qq_app_id=coalesce($9,qq_app_id),
        qq_app_secret_enc=coalesce($10,qq_app_secret_enc),updated_at=now() WHERE id=$1 RETURNING ${clientFields}`,
        [
          id,
          q.name ?? null,
          q.status ?? null,
          q.outputMode ?? null,
          q.scopes ?? null,
          q.ipAllowlist ?? null,
          q.webhookUrl ?? null,
          encrypt(ctx, id, 'webhook_secret_enc', q.webhookUrl ? randomToken() : undefined),
          q.qqAppId ?? null,
          encrypt(ctx, id, 'qq_app_secret_enc', q.qqAppSecret),
        ],
      );
      await audit(tx, userId, req, 'bot_client.update', 'bot_client', id, {
        status: updated.status,
        scopes: updated.scopes,
      });
      return updated;
    });
    return { client };
  });
  app.post(ROUTES.adminBotClientRotateSecret(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const { id } = idParam.parse(req.params);
    const { graceSeconds } = rotateBotSecretRequestSchema.parse(req.body);
    const secret = randomToken();
    const client = await changeClient(ctx, async (tx) => {
      const [row] = await tx.query<{ secret_enc: string; rotating: boolean }>(
        `SELECT secret_enc,
        previous_secret_expires_at>now() AS rotating FROM bot_clients WHERE id=$1 FOR UPDATE`,
        [id],
      );
      if (!row) fail('not_found');
      if (row.rotating && graceSeconds) fail('rotation_in_progress');
      // AAD binds ciphertext to its column. Re-seal the retiring value.
      const previous = graceSeconds
        ? open(ctx.env, row.secret_enc, `bot_clients:${id}:secret_enc`)
        : undefined;
      const [updated] = await tx.query<BotClient>(
        `UPDATE bot_clients SET secret_enc=$2,previous_secret_enc=$3,
        previous_secret_expires_at=CASE WHEN $4::int>0 THEN now()+$4*interval '1 second' END,
        updated_at=now() WHERE id=$1 RETURNING ${clientFields}`,
        [
          id,
          encrypt(ctx, id, 'secret_enc', secret),
          encrypt(ctx, id, 'previous_secret_enc', previous),
          graceSeconds,
        ],
      );
      await audit(tx, userId, req, 'bot_client.rotate', 'bot_client', id, { graceSeconds });
      return updated;
    });
    return { client, secret, previousSecretExpiresAt: client.previousSecretExpiresAt };
  });
  app.get(ROUTES.adminBotClientGroups(':id'), async (req) => {
    await guard(ctx, req, 'admin');
    const { id } = idParam.parse(req.params);
    return recent(
      ctx.db,
      `SELECT ${groupFields} FROM bot_groups WHERE bot_client_id=$1`,
      [id],
      botGroupsQuerySchema.parse(req.query),
      'last_seen_at',
      'id',
    );
  });
  app.patch(ROUTES.adminBotGroup(':id'), async (req) => {
    const { userId } = await guard(ctx, req, 'admin', true);
    const { id } = idParam.parse(req.params);
    const q = updateBotGroupRequestSchema.parse(req.body);
    return ctx.db.tx(async (tx) => {
      const [group] = await tx.query(
        `UPDATE bot_groups SET status=coalesce($2,status),
        ask_per_minute=coalesce($3,ask_per_minute),ask_per_day=coalesce($4,ask_per_day),
        proactive_enabled=coalesce($5,proactive_enabled),
        submission_notify_enabled=coalesce($6,submission_notify_enabled),
        review_notify_enabled=coalesce($7,review_notify_enabled)
        WHERE id=$1 RETURNING ${groupFields}`,
        [
          id,
          q.status ?? null,
          q.askPerMinute ?? null,
          q.askPerDay ?? null,
          q.proactiveEnabled ?? null,
          q.submissionNotifyEnabled ?? null,
          q.reviewNotifyEnabled ?? null,
        ],
      );
      if (!group) fail('not_found');
      await audit(tx, userId, req, 'bot_group.update', 'bot_group', id, q);
      return { group };
    });
  });
}
