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
const avEngineChoice = z.enum(['auto', 'virustotal', 'clamav', 'none']);

export type AvEngineChoice = z.infer<typeof avEngineChoice>;
export type ResolvedAvEngine = 'virustotal' | 'clamav' | 'none';

export function normalizeChatCompletionsEndpoint(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function supportsLightweightReasoningEffort(model: string): boolean {
  return /^(?:gemini-|o1|o3|o4|gpt-5)/i.test(model.trim());
}

export function resolveActiveAvEngine(input: {
  avEngine: AvEngineChoice;
  virustotalApiKey?: string;
  clamavHost?: string;
}): ResolvedAvEngine {
  if (input.avEngine === 'none') return 'none';
  if (input.avEngine === 'virustotal') {
    return input.virustotalApiKey ? 'virustotal' : 'none';
  }
  if (input.avEngine === 'clamav') {
    return input.clamavHost ? 'clamav' : 'none';
  }
  if (input.virustotalApiKey) return 'virustotal';
  if (input.clamavHost) return 'clamav';
  return 'none';
}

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
  const virustotalApiKey = scs('VIRUSTOTAL_API_KEY');
  const virustotalApiBase = (
    scs('VIRUSTOTAL_API_BASE') ?? 'https://www.virustotal.com/api/v3'
  ).replace(/\/+$/, '');
  const clamavHost = scs('CLAMAV_HOST');
  const avEngine = avEngineChoice.catch('auto').parse(scs('AV_ENGINE')?.toLowerCase());
  const resolvedAvEngine = resolveActiveAvEngine({ avEngine, virustotalApiKey, clamavHost });
  const avScanTimeoutMs = positive.catch(60_000).parse(scs('AV_SCAN_TIMEOUT_MS'));
  const avFailOpen = flag.catch(true).parse(scs('AV_FAIL_OPEN') ?? 'true');

  const aiPrereviewEnabled = flag.catch(false).parse(scs('AI_PREREVIEW_ENABLED'));
  const rawAiBaseUrl =
    scs('AI_PREREVIEW_BASE_URL') ??
    scs('AI_PREREVIEW_URL') ??
    scs('ASSISTANT_CHAT_URL') ??
    scs('CHAT_BASE_URL') ??
    scs('CHAT_URL') ??
    'https://api.deepseek.com/chat/completions';
  const aiPrereviewEndpoint = normalizeChatCompletionsEndpoint(rawAiBaseUrl);
  const aiPrereviewModel =
    scs('AI_PREREVIEW_MODEL') ??
    scs('ASSISTANT_CHAT_MODEL') ??
    scs('CHAT_MODEL') ??
    'deepseek-v4-flash';
  const aiPrereviewApiKey =
    scs('AI_PREREVIEW_API_KEY') ?? scs('ASSISTANT_CHAT_API_KEY') ?? scs('CHAT_API_KEY') ?? '';
  const aiPrereviewMaxImages = z.coerce
    .number()
    .int()
    .min(0)
    .max(20)
    .catch(6)
    .parse(scs('AI_PREREVIEW_MAX_IMAGES') ?? '6');
  const aiPrereviewTimeoutMs = positive.catch(45_000).parse(scs('AI_PREREVIEW_TIMEOUT_MS'));
  const rawDisableThinking =
    scs('AI_PREREVIEW_DISABLE_THINKING') ?? scs('ASSISTANT_CHAT_DISABLE_THINKING');
  const aiPrereviewDisableThinking =
    rawDisableThinking !== undefined
      ? flag.catch(true).parse(rawDisableThinking.toLowerCase())
      : undefined;
  const explicitReasoningEffort =
    scs('AI_PREREVIEW_REASONING_EFFORT') ?? scs('ASSISTANT_CHAT_REASONING_EFFORT');
  const aiPrereviewReasoningEffort =
    explicitReasoningEffort ??
    (aiPrereviewDisableThinking === undefined &&
    supportsLightweightReasoningEffort(aiPrereviewModel)
      ? 'minimal'
      : undefined);

  const rawOnebotUrl = scs('ONEBOT_HTTP_URL');
  const onebotHttpUrl = rawOnebotUrl ? rawOnebotUrl.replace(/\/+$/, '') : undefined;
  const onebotAccessToken = scs('ONEBOT_ACCESS_TOKEN');
  const onebotTimeoutMs = positive.catch(8_000).parse(scs('ONEBOT_TIMEOUT_MS'));
  const botSubmissionNotifyEnabled = flag
    .catch(true)
    .parse((scs('BOT_SUBMISSION_NOTIFY_ENABLED') ?? 'true').toLowerCase());
  const botSubmissionGroupIds = list.parse(scs('BOT_SUBMISSION_GROUP_IDS') ?? '');
  const botReviewGroupIds = list.parse(
    scs('BOT_REVIEW_GROUP_ID') ?? scs('BOT_REVIEW_GROUP_IDS') ?? '',
  );
  const reviewEmailNotifyEnabled = flag
    .catch(true)
    .parse((scs('REVIEW_EMAIL_NOTIFY_ENABLED') ?? 'true').toLowerCase());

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
    clamavHost,
    virustotalApiKey,
    virustotalApiBase,
    avEngine,
    resolvedAvEngine,
    avScanTimeoutMs,
    avFailOpen,
    aiPrereviewEnabled,
    aiPrereviewEndpoint,
    aiPrereviewModel,
    aiPrereviewApiKey,
    aiPrereviewMaxImages,
    aiPrereviewTimeoutMs,
    aiPrereviewReasoningEffort,
    aiPrereviewDisableThinking,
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
    onebotHttpUrl,
    onebotAccessToken,
    onebotTimeoutMs,
    botSubmissionNotifyEnabled,
    botSubmissionGroupIds,
    botReviewGroupIds,
    reviewEmailNotifyEnabled,
    workerId: scs('WORKER_ID') ?? hostname() + '-' + process.pid,
    assistantEmbeddingDimensions: positive.catch(1024).parse(scs('ASSISTANT_EMBEDDING_DIMENSIONS')),
    assistantEmbeddingModel: scs('ASSISTANT_EMBEDDING_MODEL') ?? 'text-embedding-v4',
    assistantIndexPath: scs('ASSISTANT_INDEX_PATH') ?? 'assistant-data/scswiki-rag-index.json',
  };
}
export type Env = ReturnType<typeof readEnv>;
