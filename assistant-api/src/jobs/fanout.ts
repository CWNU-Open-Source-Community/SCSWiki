import { randomBytes } from 'node:crypto';
import { assertQqSafe, toQqSafeText, botWebhookEventSchema } from '@scswiki/shared';
import type { Context } from '../context';
import { signature, type Client } from '../bot/auth';
import { sendQq } from '../integrations/qq-official';
import { open } from '../lib/crypto-box';
import { sendWebhook } from '../lib/ssrf-guard';
import { limit } from '../http/guards';

export async function fanout(ctx: Context, id: string) {
  await ctx.db.query(
    `INSERT INTO webhook_deliveries(bot_client_id,notification_id)
 SELECT DISTINCT c.id,n.id FROM notifications n JOIN qq_bindings q ON q.user_id=n.user_id AND q.unbound_at IS NULL
 JOIN submissions s ON s.id=(n.payload->>'submissionId')::uuid AND s.status='approved' AND s.credit_mode='public'
 JOIN bot_clients c ON c.id=q.bot_client_id AND c.status='active'
 WHERE n.id=$1 AND n.kind='submission.approved' AND n.bot_delivered_at IS NULL AND
 ((c.kind IN ('custom','onebot') AND c.webhook_url IS NOT NULL) OR
 (c.kind='qq_official' AND c.qq_app_secret_enc IS NOT NULL AND EXISTS
 (SELECT 1 FROM bot_groups g WHERE g.bot_client_id=c.id AND g.status='active' AND g.proactive_enabled)))
 ON CONFLICT DO NOTHING`,
    [id],
  );
}

type Delivery = {
  id: string;
  notification_id: string;
  bot_client_id: string;
  attempts: number;
  created_at: Date;
};
type Recipient = Client & {
  webhook_url: string;
  webhook_secret_enc: string;
  title: string;
  points: number;
  display_name: string;
  bindings: { id: string; value: string }[];
};
const delays = [30, 120, 600, 3600, 21600];

async function official(ctx: Context, client: Recipient, text: string) {
  const hour = (new Date().getUTCHours() + 8) % 24;
  if (hour < 8 || hour >= 22) return false;
  const groups = await ctx.db.query<{ id: string; external_group_id: string }>(
    `SELECT id,external_group_id FROM bot_groups
 WHERE bot_client_id=$1 AND proactive_enabled AND status='active'`,
    [client.id],
  );
  const secret = open(
    ctx.env,
    client.qq_app_secret_enc!,
    `bot_clients:${client.id}:qq_app_secret_enc`,
  );
  let sent = false;
  for (const group of groups) {
    await limit(ctx, 'qq.proactive.client', client.id, 30, 60);
    await limit(ctx, 'qq.proactive.group', group.id, 20, 60);
    await limit(ctx, 'qq.proactive.daily', group.id, 1000, 86400);
    const code = await sendQq(
      client.qq_app_id!,
      secret,
      { kind: 'groups', id: group.external_group_id },
      text,
    );
    if (code === 40034105)
      await ctx.db.query('UPDATE bot_groups SET proactive_enabled=false WHERE id=$1', [group.id]);
    if (code === 0) sent = true;
  }
  return sent;
}

async function send(ctx: Context, d: Delivery) {
  const [client] = await ctx.db.query<Recipient>(
    `SELECT c.*,s.title,s.awarded_points AS points,u.display_name,
 (SELECT jsonb_agg(jsonb_build_object('id',q.id,'value',q.external_user_enc)) FROM qq_bindings q
  WHERE q.bot_client_id=c.id AND q.user_id=u.id AND q.unbound_at IS NULL) AS bindings
 FROM bot_clients c CROSS JOIN notifications n JOIN users u ON u.id=n.user_id AND u.status='active'
 JOIN submissions s ON s.id=(n.payload->>'submissionId')::uuid AND s.credit_mode='public' AND s.status='approved'
 WHERE c.id=$1 AND c.status='active' AND n.id=$2 AND n.kind='submission.approved'
 AND (n.bot_delivered_at IS NULL OR EXISTS(SELECT 1 FROM webhook_deliveries WHERE notification_id=n.id AND status='done'))
 AND NOT EXISTS(SELECT 1 FROM knowledge_patches WHERE submission_id=s.id AND (status='revoked' OR page_source=''))`,
    [d.bot_client_id, d.notification_id],
  );
  if (!client?.bindings?.length) return 'skip';
  const clean = (v: string) => (client.output_mode === 'qq_official_safe' ? toQqSafeText(v) : v);
  const displayName = clean(client.display_name),
    title = clean(client.title),
    points = client.points;
  const text = clean(`🎉 恭喜${displayName}！投稿《${title}》已通过审核，+${points} 分。`);
  if (client.kind === 'qq_official') return (await official(ctx, client, text)) ? 'done' : 'skip';
  if (!client.webhook_url) return 'skip';
  const externalUserIds = client.bindings.map((binding) =>
    clean(open(ctx.env, binding.value, `qq_bindings:${binding.id}:external_user_enc`)),
  );
  const event = botWebhookEventSchema.parse({
    id: d.id,
    type: 'submission.approved',
    createdAt: new Date(d.created_at).toISOString(),
    data: { externalUserIds, displayName, title, points, text },
  });
  const body =
    client.output_mode === 'qq_official_safe' ? assertQqSafe(event) : JSON.stringify(event);
  const ts = String(Math.floor(Date.now() / 1000)),
    nonce = randomBytes(24).toString('base64url');
  const secret = open(
    ctx.env,
    client.webhook_secret_enc,
    `bot_clients:${client.id}:webhook_secret_enc`,
  );
  const url = new URL(client.webhook_url);
  const success = await sendWebhook(
    url.href,
    {
      'Content-Type': 'application/json',
      'X-Scs-Webhook-Id': d.id,
      'X-Scs-Webhook-Timestamp': ts,
      'X-Scs-Webhook-Nonce': nonce,
      'X-Scs-Webhook-Signature': signature(
        secret,
        'POST',
        url.pathname + url.search,
        ts,
        nonce,
        body,
      ),
    },
    body,
  );
  return success ? 'done' : 'retry';
}

export async function deliver(ctx: Context) {
  const deliveries = await ctx.db
    .query<Delivery>(`UPDATE webhook_deliveries SET status='processing',attempts=attempts+1,locked_until=now()+interval '5 minutes'
 WHERE id IN (SELECT id FROM webhook_deliveries WHERE status IN ('pending','processing','failed_retryable') AND next_attempt_at<=now()
 AND (locked_until IS NULL OR locked_until<now()) ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 5) RETURNING *`);
  for (const row of deliveries) {
    const result = await send(ctx, row).catch(() => 'retry');
    const next =
      result === 'done'
        ? 'done'
        : result === 'skip' || row.attempts > delays.length
          ? 'dead'
          : 'failed_retryable';
    await ctx.db.tx(async (tx) => {
      const saved = await tx.query(
        `UPDATE webhook_deliveries SET status=$2::job_status,locked_until=NULL,
    delivered_at=CASE WHEN $2::job_status='done' THEN now() ELSE NULL END,last_error=$3,next_attempt_at=now()+$4*interval '1 second'
    WHERE id=$1 AND status='processing' AND attempts=$5 AND locked_until>now() RETURNING id`,
        [
          row.id,
          next,
          next === 'done' ? null : result === 'skip' ? 'inactive' : 'failed',
          delays[row.attempts - 1] ?? 0,
          row.attempts,
        ],
      );
      if (saved.length && next === 'done')
        await tx.query(
          'UPDATE notifications SET bot_delivered_at=now(),bot_client_id=$2 WHERE id=$1 AND bot_delivered_at IS NULL',
          [row.notification_id, row.bot_client_id],
        );
    });
  }
}
