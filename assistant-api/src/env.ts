import { hostname } from 'node:os';
import { z } from 'zod';

export const defaultAllowedOrigins = [
  'https://scswiki.com',
  'https://www.scswiki.com',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];
const list = z.string().transform((v) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const positive = z.coerce.number().int().positive();

// Read only explicitly named configuration. Whitespace in a copied template is unset.
export function readEnv(input: NodeJS.ProcessEnv = process.env) {
  const read = (key: string) => input[key]?.trim() || undefined;
  const scs = (key: string) => read('SCS_' + key);
  const databaseUrl = scs('DATABASE_URL');
  const csrfSecret = scs('CSRF_SECRET') ?? '';
  const otpPepper = scs('OTP_PEPPER') ?? '';
  const piiHmacKey = scs('PII_HMAC_KEY') ?? '';
  const secretKeys = scs('SECRET_KEYS') ?? '';
  // An explicitly empty list disables the default, including in tests.
  const reviewOnlyHandles: ReadonlySet<string> = new Set(
    list.parse((input.SCS_REVIEW_ONLY_HANDLES ?? 'scswiki-admin').toLowerCase()),
  );
  const keys = secretKeys.split(',');
  const configured = Boolean(
    databaseUrl &&
    csrfSecret &&
    otpPepper &&
    piiHmacKey &&
    secretKeys &&
    keys.every((item) => /^[\w-]+:[a-zA-Z0-9+/]{43}=$/.test(item)) &&
    new Set(keys.map((entry) => entry.split(':')[0])).size === keys.length,
  );
  return {
    configured,
    databaseUrl,
    migrationDatabaseUrl: scs('MIGRATION_DATABASE_URL') ?? databaseUrl,
    csrfSecret,
    otpPepper,
    piiHmacKey,
    secretKeys,
    redisUrl: scs('REDIS_URL'),
    siteOrigin: scs('SITE_ORIGIN') ?? 'https://scswiki.com',
    apiOrigin: scs('API_ORIGIN') ?? 'https://api.scswiki.com',
    trustedProxies: list.parse(scs('TRUSTED_PROXIES') ?? '127.0.0.1,::1'),
    allowedOrigins: list.parse(scs('ASSISTANT_ALLOWED_ORIGINS') ?? defaultAllowedOrigins.join(',')),
    smtpUrl: scs('SMTP_URL'),
    mailFrom: scs('MAIL_FROM'),
    githubOauthClientId: scs('GITHUB_OAUTH_CLIENT_ID'),
    githubOauthClientSecret: scs('GITHUB_OAUTH_CLIENT_SECRET'),
    googleOauthClientId: scs('GOOGLE_OAUTH_CLIENT_ID'),
    googleOauthClientSecret: scs('GOOGLE_OAUTH_CLIENT_SECRET'),
    oauthHttpProxy: read('OAUTH_HTTP_PROXY'),
    storageEndpoint: scs('STORAGE_ENDPOINT'),
    storageRegion: scs('STORAGE_REGION') ?? 'auto',
    storageAccessKeyId: scs('STORAGE_ACCESS_KEY_ID'),
    storageSecretAccessKey: scs('STORAGE_SECRET_ACCESS_KEY'),
    storagePublicBucket: scs('STORAGE_PUBLIC_BUCKET'),
    storageQuarantineBucket: scs('STORAGE_QUARANTINE_BUCKET'),
    storagePublicBaseUrl: scs('STORAGE_PUBLIC_BASE_URL'),
    storageForcePathStyle: flag.catch(false).parse(scs('STORAGE_FORCE_PATH_STYLE')),
    clamavHost: scs('CLAMAV_HOST'),
    legacyCutoffAt: scs('LEGACY_CUTOFF_AT'),
    reviewOnlyHandles,
    contentRepoDir: scs('CONTENT_REPO_DIR'),
    gitSyncEnabled: flag.catch(false).parse(scs('GIT_SYNC_ENABLED')),
    gitSyncAutoMerge: flag.catch(false).parse(scs('GIT_SYNC_AUTO_MERGE') ?? 'true'),
    gitSyncMinIntervalSeconds: z.coerce
      .number()
      .int()
      .nonnegative()
      .catch(600)
      .parse(scs('GIT_SYNC_MIN_INTERVAL_SECONDS')),
    gitSyncMaxBatch: positive.max(10).catch(10).parse(scs('GIT_SYNC_MAX_BATCH')),
    githubRepository: scs('GITHUB_REPOSITORY'),
    githubAppId: scs('GITHUB_APP_ID'),
    githubAppInstallationId: scs('GITHUB_APP_INSTALLATION_ID'),
    githubAppPrivateKeyPath: scs('GITHUB_APP_PRIVATE_KEY_PATH'),
    githubWebhookSecret: scs('GITHUB_WEBHOOK_SECRET'),
    botAskDailyCap: z.coerce
      .number()
      .int()
      .nonnegative()
      .catch(1500)
      .parse(scs('BOT_ASK_DAILY_CAP')),
    workerId: scs('WORKER_ID') ?? hostname() + '-' + process.pid,
    assistantEmbeddingDimensions: positive.catch(1024).parse(scs('ASSISTANT_EMBEDDING_DIMENSIONS')),
    assistantEmbeddingModel: scs('ASSISTANT_EMBEDDING_MODEL') ?? 'text-embedding-v4',
    assistantIndexPath: scs('ASSISTANT_INDEX_PATH') ?? 'assistant-data/scswiki-rag-index.json',
  };
}
export type Env = ReturnType<typeof readEnv>;
