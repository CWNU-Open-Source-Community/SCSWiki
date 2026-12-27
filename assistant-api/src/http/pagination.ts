import { fail } from './errors';
export type Cursor = { key: string | number; id: string };
export function encodeCursor(key: Cursor['key'], id: string) {
  return Buffer.from(JSON.stringify({ key, id })).toString('base64url');
}
export function decodeCursor(cursor?: string): Cursor | null {
  if (cursor === undefined) return null;
  if (!/^[\w-]{1,500}$/.test(cursor)) fail('validation_failed');
  try {
    const raw = Buffer.from(cursor, 'base64url');
    const obj: unknown = JSON.parse(raw.toString('utf8'));
    if (
      raw.toString('base64url') === cursor &&
      obj &&
      typeof obj === 'object' &&
      'key' in obj &&
      'id' in obj &&
      (typeof obj.key === 'string' || (typeof obj.key === 'number' && Number.isFinite(obj.key))) &&
      typeof obj.id === 'string' &&
      obj.id.length > 0
    )
      return { key: obj.key, id: obj.id };
  } catch {
    /* malformed cursor */
  }
  fail('validation_failed');
}
