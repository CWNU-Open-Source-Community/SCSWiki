import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { z } from 'zod';
import { assertQqSafe, qqOfficialValidationSchema } from '@scswiki/shared';

function key(secret: string) {
  if (!secret) throw new Error('Missing QQ configuration');
  const bytes = Buffer.from(secret.repeat(Math.ceil(32 / Buffer.byteLength(secret)))).subarray(
    0,
    32,
  );
  return createPrivateKey({
    format: 'der',
    type: 'pkcs8',
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), bytes]),
  });
}
export function validation(secret: string, body: unknown) {
  const { d } = qqOfficialValidationSchema.parse(body);
  return {
    plain_token: d.plain_token,
    signature: sign(null, Buffer.from(d.event_ts + d.plain_token), key(secret)).toString('hex'),
  };
}
export function verifyEvent(secret: string, timestamp: string, raw: Buffer, signature: string) {
  if (
    !/^\d{10}$/.test(timestamp) ||
    !/^[a-f0-9]{128}$/i.test(signature) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
  )
    return false;
  return verify(
    null,
    Buffer.concat([Buffer.from(timestamp), raw]),
    createPublicKey(key(secret)),
    Buffer.from(signature, 'hex'),
  );
}

const origin = 'https://api.bot.qq.com';
const accessTokens = new Map<string, { value: string; expires: number }>();
async function access(appId: string, clientSecret: string, refresh: boolean) {
  const cached = accessTokens.get(appId);
  if (!refresh && cached && cached.expires > Date.now()) return cached.value;
  const response = await fetch(origin + '/app/getAppAccessToken', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ appId, clientSecret }),
    signal: AbortSignal.timeout(5000),
  });
  const data = z
    .object({
      access_token: z.string().min(1),
      expires_in: z.coerce.number().positive(),
      code: z.number().optional(),
    })
    .parse(await response.json());
  if (!response.ok || data.code) throw new Error('QQ authentication failed');
  accessTokens.set(appId, {
    value: data.access_token,
    expires: Date.now() + (Math.min(data.expires_in, 7200) - 60) * 1000,
  });
  return data.access_token;
}
export type Destination = { kind: 'groups' | 'users'; id: string; messageId?: string };
export async function sendQq(appId: string, secret: string, to: Destination, content: string) {
  assertQqSafe({ content });
  const body = JSON.stringify({
    msg_type: 0,
    content,
    ...(to.messageId ? { msg_id: to.messageId, msg_seq: 1 } : {}),
  });
  let refresh = false;
  for (let n = 0; n <= 3; n++) {
    const token = await access(appId, secret, refresh);
    const res = await fetch(`${origin}/v2/${to.kind}/${encodeURIComponent(to.id)}/messages`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: 'QQBot ' + token },
      body,
      signal: AbortSignal.timeout(5000),
    });
    const { code } = z.object({ code: z.number().optional() }).parse(await res.json());
    if (res.ok && !code) return 0;
    refresh = code === 40011027;
    if (n === 3 || (!refresh && !/^5\d{7}$/.test(String(code)))) return code ?? res.status;
  }
  throw new Error('QQ delivery failed');
}
