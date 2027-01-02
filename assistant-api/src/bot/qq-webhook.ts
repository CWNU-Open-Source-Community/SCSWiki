import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  API_PREFIX,
  ROUTES,
  botCommandRequestSchema,
  uuidSchema,
  toQqSafeText,
  type BotCommand,
} from '@scswiki/shared';
import type { Context } from '../context';
import { open } from '../lib/crypto-box';
import { sha256 } from '../lib/hmac';
import { fail, ApiError } from '../http/errors';
import { isValidQqRefIdx, sendQq, validation, verifyEvent } from '../integrations/qq-official';
import { loadClient, type Client } from './auth';
import { dispatch, parseCommand } from './dispatcher';
import { buildQqErrorMarkdown, buildQqMarkdown, type QqMarkdownPair } from './qq-markdown';

const incoming = z.object({
  op: z.literal(0),
  t: z.string().max(128),
  id: z.string().max(512).optional(),
  d: z.record(z.unknown()),
});
const message = z.object({
  id: z.string().min(1).max(512),
  content: z.string(),
  group_openid: z.string().max(512).optional(),
  author: z.object({
    id: z.string().max(512).optional(),
    member_openid: z.string().max(512).optional(),
    user_openid: z.string().max(512).optional(),
  }),
});
const groupType = 'GROUP_AT_MESSAGE_CREATE';
type Event = z.infer<typeof incoming>;

function extractRefTokenFromString(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (isValidQqRefIdx(trimmed)) return trimmed;
  const kvMatch = /^(?:msg_idx|ref_idx)\s*=\s*(REFIDX_[A-Za-z0-9+/=_-]{4,256})$/.exec(trimmed);
  if (kvMatch && isValidQqRefIdx(kvMatch[1])) return kvMatch[1];
  return undefined;
}

function extractRefTokenFromRecord(rec: Record<string, unknown>): string | undefined {
  for (const field of ['msg_idx', 'ref_idx', 'message_id']) {
    const val = rec[field];
    if (typeof val === 'string') {
      const token = extractRefTokenFromString(val);
      if (token) return token;
    }
  }
  const keyName = rec.key ?? rec.k;
  const valName = rec.value ?? rec.v;
  if (
    typeof keyName === 'string' &&
    /^(?:msg_idx|ref_idx)$/.test(keyName.trim()) &&
    typeof valName === 'string'
  ) {
    const token = extractRefTokenFromString(valName);
    if (token) return token;
  }
  return undefined;
}

export function extractQqMessageRefId(rawD: Record<string, unknown>): string | undefined {
  const scene = rawD.message_scene;
  if (!scene || typeof scene !== 'object') return undefined;
  const ext = (scene as Record<string, unknown>).ext;
  if (Array.isArray(ext)) {
    for (const entry of ext) {
      if (typeof entry === 'string') {
        const token = extractRefTokenFromString(entry);
        if (token) return token;
      } else if (entry && typeof entry === 'object') {
        const token = extractRefTokenFromRecord(entry as Record<string, unknown>);
        if (token) return token;
      }
    }
  } else if (ext && typeof ext === 'object') {
    return extractRefTokenFromRecord(ext as Record<string, unknown>);
  }
  return undefined;
}

async function processEvent(
  ctx: Context,
  client: Client,
  event: Event,
  secret: string,
  id: string,
) {
  const [claim] = await ctx.db.query(
    `UPDATE bot_inbound_events SET status='processing'
 WHERE id=$1 AND status='pending' AND reply_deadline_at>now() RETURNING id`,
    [id],
  );
  if (!claim) return;
  let sent = 0,
    lastError: string | null = null,
    stage: 'payload_invalid' | 'dispatch_failed' | 'delivery_failed' = 'payload_invalid';
  try {
    const d = message.parse(event.d);
    const group = event.t === groupType;
    const isC2C = !group;
    const user = group ? d.author.member_openid : (d.author.user_openid ?? d.author.id);
    if (!user || (group && !d.group_openid)) throw new Error('Missing sender');
    const text =
      d.content.replace(/^\s*(?:<@!?\w+>|<qqbot-at-user\s+id="[^"]*"\s*\/>)\s*/i, '').trim() ||
      '/help';
    const messageRefId = extractQqMessageRefId(event.d);
    const caller = botCommandRequestSchema.parse({
      text,
      messageId: 'qq:' + sha256(d.id),
      externalUserId: user,
      externalUserKind: group ? 'member_openid' : 'user_openid',
      externalGroupId: group ? d.group_openid : null,
      outputMode: 'qq_official_safe',
    });
    stage = 'dispatch_failed';
    const parsedInput = parseCommand(caller.text);
    let command: BotCommand | 'error' = parsedInput.command;
    let plainContent: string;
    let markdown: QqMarkdownPair;
    try {
      const result = await dispatch(ctx, client, caller, parsedInput, {
        requestId: id,
        start: Date.now(),
        route: 'QQ ' + ROUTES.botCommand,
        command: true,
      });
      if (!result) return;
      command = result.envelope.command;
      plainContent = result.envelope.text;
      markdown = buildQqMarkdown(result.envelope, {
        siteOrigin: ctx.env.siteOrigin,
        rawText: text,
        isC2C,
      });
    } catch (error) {
      if (!(error instanceof ApiError) || ['group_blocked', 'scope_missing'].includes(error.code)) {
        if (error instanceof ApiError) lastError = error.code;
        throw error;
      }
      command = 'error';
      plainContent = toQqSafeText(error.message);
      markdown = buildQqErrorMarkdown(error.message, {
        siteOrigin: ctx.env.siteOrigin,
        isC2C,
      });
    }
    const plainSafe = group ? '\n' + plainContent.trimStart() : plainContent;
    stage = 'delivery_failed';
    const delivery = await sendQq(
      client.qq_app_id!,
      secret,
      {
        kind: group ? 'groups' : 'users',
        id: group ? d.group_openid! : user,
        messageId: d.id,
        ...(messageRefId ? { messageRefId } : {}),
      },
      {
        botClientId: client.id,
        markdownWithLinks: markdown.markdownWithLinks,
        markdownSafe: markdown.markdownSafe,
        keyboardWithLinks: markdown.keyboardWithLinks,
        keyboardCommandsOnly: markdown.keyboardCommandsOnly,
        plainSafe,
      },
    );
    if (delivery.code !== 0) throw new Error('Delivery failed');
    sent = 1;
    console.info(
      JSON.stringify({
        event: 'qq.webhook.delivered',
        command,
        tier: delivery.tier,
        fallbackCode: delivery.fallbackCode ?? null,
      }),
    );
  } catch {
    lastError ??= stage;
  } finally {
    await ctx.db.query(
      `UPDATE bot_inbound_events SET payload=null,status=$2,replies_sent=$3,last_error=$4 WHERE id=$1 AND status='processing'`,
      [id, lastError ? 'dead' : 'done', sent, lastError],
    );
  }
}

export function registerQqWebhook(app: FastifyInstance, ctx: Context) {
  const pending = new Set<Promise<void>>();
  app.addHook('onClose', async () => {
    await Promise.allSettled(pending);
  });
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    const appId = String(req.headers['x-bot-appid'] ?? '');
    const { botClientId } = req.params as { botClientId?: string };
    if (botClientId && !uuidSchema.safeParse(botClientId).success) fail('not_found');
    const client = await loadClient(ctx, botClientId ? 'id' : 'qq_app_id', botClientId ?? appId);
    if (client?.kind !== 'qq_official' || client.status !== 'active' || !client.qq_app_secret_enc)
      fail('not_found');
    if (appId && appId !== client.qq_app_id) fail('signature_invalid');
    const secret = open(
      ctx.env,
      client.qq_app_secret_enc,
      `bot_clients:${client.id}:qq_app_secret_enc`,
    );
    if (z.object({ op: z.literal(13) }).safeParse(req.body).success)
      return validation(secret, req.body);
    if (
      !verifyEvent(
        secret,
        String(req.headers['x-signature-timestamp'] ?? ''),
        req.rawBody,
        String(req.headers['x-signature-ed25519'] ?? ''),
      )
    )
      fail('signature_invalid');
    const event = incoming.parse(req.body);
    const recognised = [groupType, 'C2C_MESSAGE_CREATE'].includes(event.t);
    const key =
      typeof event.d.id === 'string' && event.d.id.length > 0 && event.d.id.length <= 512
        ? event.d.id
        : (event.id ?? sha256(req.rawBody));
    const [entry] = await ctx.db.query<{ id: string }>(
      `INSERT INTO bot_inbound_events(bot_client_id,external_message_id,event_type,payload,reply_deadline_at,status)
   VALUES($1,$2,$3,$4::jsonb,now()+interval '1 hour',$5) ON CONFLICT DO NOTHING RETURNING id`,
      [
        client.id,
        key,
        event.t,
        recognised ? JSON.stringify(event) : null,
        recognised ? 'pending' : 'done',
      ],
    );
    reply.send({ op: 12 });
    if (entry && recognised) {
      const task = processEvent(ctx, client, event, secret, entry.id).catch(() => {
        req.log.warn({ requestId: req.id }, 'QQ event failed');
      });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
    return reply;
  };
  app.post(ROUTES.webhookQqOfficial(':botClientId'), handler);
  app.post(API_PREFIX + '/webhooks/qq-official', handler);
}
