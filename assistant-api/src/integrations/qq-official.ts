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

export const QQ_BLOCK_CACHE_TTL_MS = 10 * 60_000;

const URL_REJECT_CODES = new Set([304003, 40034028, 40034103, 40054010]);
const MARKDOWN_REJECT_CODES = new Set([
  304036, 50037, 50041, 50055, 50056, 50057, 40034012, 40034013, 40034124, 40034128,
]);
// Global errors affecting all msg_types (proactive disabled, quiet hours, reply window expired, rate limits)
const NON_FALLBACK_CODES = new Set([
  40034105, 40034111, 40034130, 304045, 304046, 304047, 304048, 40034106, 40034107, 40034108,
  40034109,
]);

export type Destination = { kind: 'groups' | 'users'; id: string; messageId?: string };
export type QqDeliveryTier = 'markdown_links' | 'markdown_safe' | 'plain_safe';
export type QqSmartPayload = {
  botClientId?: string;
  markdownWithLinks?: string;
  markdownSafe?: string;
  plainSafe: string;
  initialMsgSeq?: number;
};
export type QqDeliveryResult = {
  code: number;
  tier: QqDeliveryTier;
  fallbackCode?: number;
  msgSeq: number;
};

type BlockState = {
  urlBlockedUntil: number;
  markdownBlockedUntil: number;
};
const blockStates = new Map<string, BlockState>();

export function getQqDeliveryBlockState(cacheKey: string, now = Date.now()) {
  const current = blockStates.get(cacheKey);
  if (current && current.urlBlockedUntil <= now && current.markdownBlockedUntil <= now) {
    blockStates.delete(cacheKey);
    return {
      urlBlockedUntil: 0,
      markdownBlockedUntil: 0,
      urlBlocked: false,
      markdownBlocked: false,
    };
  }
  return {
    urlBlockedUntil: current?.urlBlockedUntil ?? 0,
    markdownBlockedUntil: current?.markdownBlockedUntil ?? 0,
    urlBlocked: (current?.urlBlockedUntil ?? 0) > now,
    markdownBlocked: (current?.markdownBlockedUntil ?? 0) > now,
  };
}

function setBlockState(
  cacheKey: string,
  patch: { urlBlockedUntil?: number; markdownBlockedUntil?: number },
) {
  const prev = blockStates.get(cacheKey) ?? { urlBlockedUntil: 0, markdownBlockedUntil: 0 };
  blockStates.set(cacheKey, {
    urlBlockedUntil: Math.max(prev.urlBlockedUntil, patch.urlBlockedUntil ?? 0),
    markdownBlockedUntil: Math.max(prev.markdownBlockedUntil, patch.markdownBlockedUntil ?? 0),
  });
}

export function resetQqDeliveryState(cacheKey?: string) {
  if (cacheKey !== undefined) blockStates.delete(cacheKey);
  else blockStates.clear();
}

const qqSendResponseSchema = z.object({
  code: z.number().optional(),
  err_code: z.number().optional(),
  message: z.string().optional(),
});

type SendOutcome =
  | { ok: true; status: number }
  | { ok: false; status: number; code?: number; errCode?: number; message: string };

function isServer5xxCode(code: number | undefined): boolean {
  return code !== undefined && /^5\d{7}$/.test(String(code));
}

async function postMessageWithRetry(
  appId: string,
  secret: string,
  to: Destination,
  body: string,
): Promise<SendOutcome> {
  const endpoint = `${origin}/v2/${to.kind}/${encodeURIComponent(to.id)}/messages`;
  let refresh = false;
  for (let n = 0; n <= 3; n++) {
    const token = await access(appId, secret, refresh);
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', authorization: 'QQBot ' + token },
        body,
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      if (n < 3) {
        refresh = false;
        continue;
      }
      throw error;
    }
    const rawJson: unknown = await res.json().catch(() => ({}));
    const parsed = qqSendResponseSchema.safeParse(rawJson);
    const code = parsed.success ? parsed.data.code : undefined;
    const errCode = parsed.success ? parsed.data.err_code : undefined;
    const message = parsed.success ? (parsed.data.message ?? '') : '';

    if (res.ok && !code && !errCode) {
      return { ok: true, status: res.status };
    }

    refresh = code === 40011027 || errCode === 40011027;
    const transient =
      refresh || res.status >= 500 || isServer5xxCode(code) || isServer5xxCode(errCode);
    if (n < 3 && transient) {
      continue;
    }
    return { ok: false, status: res.status, code, errCode, message };
  }
  throw new Error('QQ delivery failed');
}

function buildMarkdownBody(markdownContent: string, to: Destination, seq: number): string {
  // msg_type: 2 MUST NOT include top-level `content` (50037) and markdown.content MUST NOT start with whitespace (50041)
  return JSON.stringify({
    msg_type: 2,
    markdown: { content: markdownContent },
    ...(to.messageId ? { msg_id: to.messageId, msg_seq: seq } : {}),
  });
}

function buildPlainBody(plainContent: string, to: Destination, seq: number): string {
  return JSON.stringify({
    msg_type: 0,
    content: plainContent,
    ...(to.messageId ? { msg_id: to.messageId, msg_seq: seq } : {}),
  });
}

function primaryErrorCode(outcome: Extract<SendOutcome, { ok: false }>): number {
  return outcome.code ?? outcome.errCode ?? outcome.status;
}

function findMatchingCode(
  outcome: Extract<SendOutcome, { ok: false }>,
  set: ReadonlySet<number>,
): number | undefined {
  if (outcome.code !== undefined && set.has(outcome.code)) return outcome.code;
  if (outcome.errCode !== undefined && set.has(outcome.errCode)) return outcome.errCode;
  return undefined;
}

function isNonFallbackOutcome(outcome: Extract<SendOutcome, { ok: false }>): number | undefined {
  const matched = findMatchingCode(outcome, NON_FALLBACK_CODES);
  if (matched !== undefined) return matched;
  if (outcome.status === 429 || /频率|限流|rate\s*limit|too\s*many/i.test(outcome.message)) {
    return primaryErrorCode(outcome);
  }
  if (outcome.status === 401 && outcome.code === undefined && outcome.errCode === undefined) {
    return 401;
  }
  return undefined;
}

function isUrlRejectedOutcome(outcome: Extract<SendOutcome, { ok: false }>): number | undefined {
  const matched = findMatchingCode(outcome, URL_REJECT_CODES);
  if (matched !== undefined) return matched;
  if (/url|链接|域名/i.test(outcome.message)) return primaryErrorCode(outcome);
  return undefined;
}

function isMarkdownRejectedOutcome(
  outcome: Extract<SendOutcome, { ok: false }>,
): number | undefined {
  const matched = findMatchingCode(outcome, MARKDOWN_REJECT_CODES);
  if (matched !== undefined) return matched;
  if (/markdown|模板/i.test(outcome.message) && !/url|链接|域名/i.test(outcome.message)) {
    return primaryErrorCode(outcome);
  }
  return undefined;
}

function isFallbackEligible4xx(outcome: Extract<SendOutcome, { ok: false }>): boolean {
  if (outcome.status >= 500 || isServer5xxCode(outcome.code) || isServer5xxCode(outcome.errCode)) {
    return false;
  }
  return (
    (outcome.status >= 400 && outcome.status < 500) ||
    outcome.code !== undefined ||
    outcome.errCode !== undefined
  );
}

export async function sendQqSmart(
  appId: string,
  secret: string,
  to: Destination,
  payload: QqSmartPayload,
): Promise<QqDeliveryResult> {
  assertQqSafe({ content: payload.plainSafe });
  const mdLinks = payload.markdownWithLinks?.trim() || undefined;
  const mdSafe = payload.markdownSafe?.trim() || undefined;
  if (mdSafe !== undefined) {
    assertQqSafe({ content: mdSafe });
  }

  const cacheKey = payload.botClientId || appId;
  const state = getQqDeliveryBlockState(cacheKey);
  let seq = payload.initialMsgSeq ?? 1;
  let fallbackCode: number | undefined;
  let skipTier2 = false;
  let pendingUrlBlock = false;
  let pendingMarkdownBlock = false;

  const resultOf = (code: number, tier: QqDeliveryTier): QqDeliveryResult => ({
    code,
    tier,
    ...(fallbackCode !== undefined ? { fallbackCode } : {}),
    msgSeq: seq,
  });

  // Tier 1: Native QQ Markdown WITH clickable https://scswiki.com/... links
  if (!state.markdownBlocked && !state.urlBlocked && mdLinks) {
    const outcome = await postMessageWithRetry(
      appId,
      secret,
      to,
      buildMarkdownBody(mdLinks, to, seq),
    );
    if (outcome.ok) {
      return resultOf(0, 'markdown_links');
    }

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_links');
    }

    const urlCode = isUrlRejectedOutcome(outcome);
    if (urlCode !== undefined) {
      setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      fallbackCode = urlCode;
      seq += 1;
    } else {
      const mdCode = isMarkdownRejectedOutcome(outcome);
      if (mdCode !== undefined) {
        setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
        fallbackCode = mdCode;
        skipTier2 = true;
        seq += 1;
      } else if (isFallbackEligible4xx(outcome)) {
        fallbackCode = primaryErrorCode(outcome);
        pendingUrlBlock = true;
        seq += 1;
      } else {
        return resultOf(primaryErrorCode(outcome), 'markdown_links');
      }
    }
  }

  // Tier 2: Native QQ Markdown with ZERO URLs/domains (assertQqSafe-verified)
  if (!state.markdownBlocked && !skipTier2 && mdSafe) {
    const outcome = await postMessageWithRetry(
      appId,
      secret,
      to,
      buildMarkdownBody(mdSafe, to, seq),
    );
    if (outcome.ok) {
      if (pendingUrlBlock) {
        setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      }
      return resultOf(0, 'markdown_safe');
    }

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_safe');
    }

    const mdCode = isMarkdownRejectedOutcome(outcome);
    if (mdCode !== undefined) {
      setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      fallbackCode = mdCode;
      seq += 1;
    } else if (isFallbackEligible4xx(outcome)) {
      fallbackCode = primaryErrorCode(outcome);
      pendingMarkdownBlock = true;
      seq += 1;
    } else {
      return resultOf(primaryErrorCode(outcome), 'markdown_safe');
    }
  }

  // Tier 3: Plain-text fallback (msg_type: 0, assertQqSafe-verified)
  const outcome = await postMessageWithRetry(
    appId,
    secret,
    to,
    buildPlainBody(payload.plainSafe, to, seq),
  );
  if (outcome.ok) {
    if (pendingMarkdownBlock) {
      setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
    }
    return resultOf(0, 'plain_safe');
  }
  return resultOf(primaryErrorCode(outcome), 'plain_safe');
}

export async function sendQq(
  appId: string,
  secret: string,
  to: Destination,
  content: string,
): Promise<number>;
export async function sendQq(
  appId: string,
  secret: string,
  to: Destination,
  payload: QqSmartPayload,
): Promise<QqDeliveryResult>;
export async function sendQq(
  appId: string,
  secret: string,
  to: Destination,
  contentOrPayload: string | QqSmartPayload,
): Promise<number | QqDeliveryResult> {
  if (typeof contentOrPayload === 'string') {
    assertQqSafe({ content: contentOrPayload });
    const outcome = await postMessageWithRetry(
      appId,
      secret,
      to,
      buildPlainBody(contentOrPayload, to, 1),
    );
    return outcome.ok ? 0 : primaryErrorCode(outcome);
  }
  return sendQqSmart(appId, secret, to, contentOrPayload);
}
