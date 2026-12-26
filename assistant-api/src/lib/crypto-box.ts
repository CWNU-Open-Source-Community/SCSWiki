import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Env } from '../env';

function key(env: Env, requested?: string) {
  const entry = env.secretKeys
    .split(',')
    .find((item) => requested === undefined || item.startsWith(requested + ':'));
  if (!entry || !/^[\w-]+:[a-zA-Z0-9+/]{43}=$/.test(entry))
    throw new Error('Invalid encryption key');
  const [id, encoded] = entry.split(':');
  return { id, bytes: Buffer.from(encoded, 'base64') };
}

export function seal(env: Env, plain: string, aad: string): string {
  const { id, bytes } = key(env);
  const iv = randomBytes(12);
  const box = createCipheriv('aes-256-gcm', bytes, iv);
  box.setAAD(Buffer.from(aad));
  const data = Buffer.concat([box.update(plain, 'utf8'), box.final()]);
  return [
    'v1',
    id,
    iv.toString('base64url'),
    data.toString('base64url'),
    box.getAuthTag().toString('base64url'),
  ].join('.');
}

export function open(env: Env, cipher: string, aad: string): string {
  const parts = cipher.split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') throw new Error('Invalid encrypted value');
  const { bytes } = key(env, parts[1]);
  const [iv, data, tag] = parts.slice(2).map((value) => {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.toString('base64url') !== value) throw new Error('Invalid encoding');
    return decoded;
  });
  if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted value');
  const box = createDecipheriv('aes-256-gcm', bytes, iv, { authTagLength: 16 });
  box.setAAD(Buffer.from(aad));
  box.setAuthTag(tag);
  return Buffer.concat([box.update(data), box.final()]).toString('utf8');
}
