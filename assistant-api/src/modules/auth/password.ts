import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { fail } from '../../http/errors';

const commonPasswords = new Set([
  '1234567890',
  '12345678901',
  '123456789012',
  '123456789123',
  '12345678910',
  '12345678900',
  '0123456789',
  '0987654321',
  '1111111111',
  '0000000000',
  '8888888888',
  '6666666666',
  '1234512345',
  '123456123456',
  '123456789a',
  'a123456789',
  'a1234567890',
  'abc1234567',
  'abc12345678',
  'abc123456789',
  'qwertyuiop',
  'qwerty1234',
  'qwerty12345',
  'qwertyuiop123',
  '1q2w3e4r5t',
  'q1w2e3r4t5',
  '1qaz2wsx3edc',
  'asdfghjkl;',
  'iloveyou123',
  'letmein123',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'password123!',
  'password1!',
  'password!!',
  'password@@',
  'p@ssw0rd123',
  'passw0rd123',
  'admin123456',
  'administrator',
  'scswiki123',
  'scswiki123456',
  'changeme123',
  'welcome123',
  'welcome1234',
]);
const prefix = 'scrypt$32768$8$3$';
const queue: Array<() => void> = [];
let active = 0;

async function derive(password: string, salt: Buffer) {
  // A waiting caller inherits the released slot before a new request can take it.
  if (active === 2) await new Promise<void>((resolve) => queue.push(resolve));
  else active++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(
        password,
        salt,
        64,
        { N: 32768, r: 8, p: 3, maxmem: 40 * 1024 * 1024 },
        (error, key) => {
          if (error) reject(error);
          else resolve(key);
        },
      );
    });
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}

export async function passwordHash(password: string) {
  const comparable = password.normalize('NFKC').trim().toLowerCase();
  if (
    password.length < 10 ||
    password.length > 128 ||
    comparable.length < 10 ||
    commonPasswords.has(comparable) ||
    /^(.)\1+$/u.test(comparable)
  )
    fail('weak_password');
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return prefix + salt.toString('base64url') + '$' + hash.toString('base64url');
}

export async function checkPassword(password: string, stored?: string | null) {
  const parsed = stored?.startsWith(prefix) ? stored.slice(prefix.length).split('$') : [];
  const salt = Buffer.from(parsed[0] ?? '', 'base64url');
  const expected = Buffer.from(parsed[1] ?? '', 'base64url');
  const actual = await derive(password, salt.length === 16 ? salt : Buffer.alloc(16));
  return (
    parsed.length === 2 &&
    salt.length === 16 &&
    expected.length === actual.length &&
    timingSafeEqual(expected, actual)
  );
}
