import type { Context } from '../context';
import { hmac } from '../lib/hmac';
import { fail } from './errors';

export async function limit(
  ctx: Context,
  rule: string,
  subject: string,
  count: number,
  seconds: number,
) {
  const key = 'scs:rl:' + rule + ':' + hmac(ctx.env.piiHmacKey, subject);
  const result = await ctx.redis.count(key, seconds);
  if (result.count > count) fail('rate_limited', undefined, undefined, result.ttl);
}
