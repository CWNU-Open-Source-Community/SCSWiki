import { BlockList, isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import type { BotOutputMode, BotScope } from '@scswiki/shared';
import type { Context } from '../context';
import { open } from '../lib/crypto-box';
import { sha256, hmac, safeEqual } from '../lib/hmac';
import { fail } from '../http/errors';

export type Client = {
  id: string;
  key_id: string;
  status: 'active' | 'disabled';
  kind: 'onebot' | 'custom' | 'qq_official';
  output_mode: BotOutputMode;
  scopes: BotScope[];
  ip_allowlist: string[];
  secret_enc: string;
  previous_secret_enc: string | null;
  previous_secret_expires_at: Date | null;
  qq_app_id: string | null;
  qq_app_secret_enc: string | null;
};
const boot = Math.floor((Date.now() - process.uptime() * 1000) / 1000);
const cache = new WeakMap<Context, Map<string, { at: number; client: Client }>>();
export function invalidateClients(ctx: Context) {
  cache.delete(ctx);
}

export async function loadClient(
  ctx: Context,
  column: 'id' | 'key_id' | 'qq_app_id',
  value: string,
) {
  let rows = cache.get(ctx);
  if (!rows) {
    rows = new Map();
    cache.set(ctx, rows);
  }
  const key = column + ':' + value;
  const previous = rows.get(key);
  if (previous && Date.now() - previous.at < 60_000) return previous.client;
  let current: Client | undefined;
  try {
    [current] = await ctx.db.query<Client>('SELECT * FROM bot_clients WHERE ' + column + '=$1', [
      value,
    ]);
  } catch {
    if (previous && Date.now() - previous.at < 86_400_000) return previous.client;
    fail('database_unavailable', undefined, undefined, 10);
  }
  if (!current) {
    rows.delete(key);
    return null;
  }
  rows.set(key, { at: Date.now(), client: current });
  return current;
}

export function signature(
  secret: string,
  method: string,
  target: string,
  ts: string,
  nonce: string,
  body: string | Buffer,
) {
  return (
    'v1=' +
    hmac(
      secret,
      ['SCS-HMAC-SHA256-V1', method.toUpperCase(), target, ts, nonce, sha256(body)].join('\n'),
    )
  );
}

export function ipAllowed(ip: string, cidrs: string[]) {
  if (!cidrs.length) return true;
  const rules = new BlockList();
  try {
    for (const cidr of cidrs) {
      const [host, prefix] = cidr.split('/');
      if (!isIP(host)) return false;
      const kind = isIP(host) === 6 ? 'ipv6' : 'ipv4';
      if (prefix === undefined) rules.addAddress(host, kind);
      else rules.addSubnet(host, Number(prefix), kind);
    }
    return rules.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
  } catch {
    return false;
  }
}

export async function authenticate(ctx: Context, req: FastifyRequest) {
  const header = (key: string) => String(req.headers['x-bot-' + key] ?? '');
  const key = header('key'),
    ts = header('timestamp'),
    nonce = header('nonce'),
    sig = header('signature');
  if (
    !/^bk_[0-9A-Z]{12}$/.test(key) ||
    !/^\d{10}$/.test(ts) ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) ||
    !/^v1=[0-9a-f]{64}$/.test(sig)
  )
    fail('bot_auth_failed');
  const client = await loadClient(ctx, 'key_id', key);
  if (client?.status !== 'active') fail('bot_auth_failed');
  if (!ipAllowed(req.ip, client.ip_allowlist)) fail('ip_not_allowed');
  if (
    Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300 ||
    (!ctx.redis.available && Number(ts) < boot)
  )
    fail('bot_auth_failed');
  const matches = (cipher: string, column: string) => {
    const secret = open(ctx.env, cipher, `bot_clients:${client.id}:${column}`);
    return safeEqual(
      sig,
      signature(secret, req.method, req.raw.url!, ts, nonce, req.rawBody ?? ''),
    );
  };
  if (
    !matches(client.secret_enc, 'secret_enc') &&
    !(
      client.previous_secret_enc &&
      client.previous_secret_expires_at &&
      new Date(client.previous_secret_expires_at).getTime() > Date.now() &&
      matches(client.previous_secret_enc, 'previous_secret_enc')
    )
  )
    fail('bot_auth_failed');
  if (!(await ctx.redis.claim(`scs:nonce:${client.id}:${nonce}`, 600))) fail('bot_replayed');
  return client;
}
