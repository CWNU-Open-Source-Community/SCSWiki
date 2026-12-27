import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { idSchema, plaintextTokenSchema, scopeSetSchema, timestampSchema } from '@scswiki/shared';
import { z } from 'zod';

import { redact } from './output';

export class CliError extends Error {
  readonly retryable: boolean;

  constructor(
    public readonly code: string,
    message: string,
    public readonly exit = 4,
    public readonly details?: unknown,
    public readonly requestId?: string,
  ) {
    super(redact(message));
    this.code = redact(code);
    this.details = details === undefined ? undefined : JSON.parse(redact(JSON.stringify(details)));
    this.requestId = requestId && redact(requestId);
    this.retryable = [1, 6, 7].includes(exit);
  }
}

export function isLoopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function safeUrl(value: string): URL {
  if (URL.canParse(value)) {
    const url = new URL(value);
    if (
      !url.username &&
      !url.password &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url)))
    )
      return url;
  }
  throw new CliError('invalid_url', '地址必须使用 HTTPS，只有本机回环地址可用 HTTP。', 2);
}

export function apiOrigin(override?: string): string {
  return safeUrl(override ?? process.env.SCSWIKI_API_URL ?? 'https://api.scswiki.com').origin;
}

const entry = z.object({
  token: plaintextTokenSchema,
  tokenId: idSchema,
  handle: z.string(),
  scopes: scopeSetSchema,
  expiresAt: timestampSchema.nullable(),
});
type Entry = z.infer<typeof entry>;
const credentials = z.object({ version: z.literal(1), hosts: z.record(entry) });

function configDir() {
  return resolve(process.env.SCSWIKI_CONFIG_DIR || join(homedir(), '.config', 'scswiki'));
}

const posix = process.platform !== 'win32';

function unsafe(file: string) {
  return new CliError(
    'unsafe_credentials',
    `请确认凭据是本人拥有的普通文件，并执行 chmod 600 "${file}"。`,
    3,
  );
}

async function readHosts(): Promise<Record<string, Entry>> {
  const file = join(configDir(), 'credentials.json');
  try {
    const before = await lstat(file);
    if (!before.isFile() || (posix && (before.uid !== process.getuid!() || before.mode & 0o077)))
      throw unsafe(file);
    // Check the opened descriptor too, so a swap between lstat and open cannot hand us another file.
    const handle = await open(
      file,
      constants.O_RDONLY | (posix ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0),
    );
    try {
      const current = await handle.stat();
      if (
        !current.isFile() ||
        current.ino !== before.ino ||
        current.dev !== before.dev ||
        (posix && (current.uid !== process.getuid!() || current.mode & 0o077))
      )
        throw unsafe(file);
      const raw = await handle.readFile('utf8');
      return credentials.parse(JSON.parse(raw)).hosts;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    if (error instanceof CliError) throw error;
    throw new CliError(
      'invalid_credentials',
      '无法读取凭据，请检查权限（chmod 600）或重新登录。',
      3,
    );
  }
}

export async function accessToken(origin: string): Promise<string> {
  const token = process.env.SCSWIKI_TOKEN || (await readHosts())[origin]?.token;
  if (!token)
    throw new CliError('token_invalid', '尚未登录。请在终端运行 npx -y scswiki login 后重试。', 3);
  if (!plaintextTokenSchema.safeParse(token).success)
    throw new CliError('token_invalid', '令牌格式错误，请重新登录。', 3);
  return token;
}

/** The stored token, which differs from accessToken() while SCSWIKI_TOKEN is set. */
export async function storedToken(origin: string): Promise<string | undefined> {
  return (await readHosts())[origin]?.token;
}

// A damaged file holds nothing worth keeping, and must not block the sign-in that replaces it.
// A file with the wrong owner or mode is still refused.
async function hostsToReplace() {
  try {
    return await readHosts();
  } catch (error) {
    if (error instanceof CliError && error.code === 'invalid_credentials') return {};
    throw error;
  }
}

/** Fails before a token is issued if saveCredential() could not store it. */
export async function checkCredentialFile() {
  await hostsToReplace();
}

export async function saveCredential(origin: string, value: Entry | null) {
  const hosts = value ? await hostsToReplace() : await readHosts();
  if (value) hosts[origin] = entry.parse(value);
  else if (hosts[origin]) delete hosts[origin];
  else return;

  const dir = configDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || (posix && info.uid !== process.getuid!())) {
    throw new CliError('unsafe_credentials', '请为凭据指定本人的独立目录。', 3);
  }
  if (posix && (info.mode & 0o777) !== 0o700) {
    if ([parse(dir).root, homedir(), process.cwd()].includes(dir)) {
      throw new CliError('unsafe_credentials', '请为凭据指定权限为 0700 的独立目录。', 3);
    }
    await chmod(dir, 0o700);
  }
  const tmp = join(dir, `.${randomUUID()}.tmp`);
  const handle = await open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(JSON.stringify({ version: 1, hosts }, null, 2) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, join(dir, 'credentials.json'));
  } finally {
    await rm(tmp, { force: true });
  }
}
