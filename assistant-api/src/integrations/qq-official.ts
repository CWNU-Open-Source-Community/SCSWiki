import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { z } from 'zod';
import { QqUnsafeError, assertQqSafe, qqOfficialValidationSchema } from '@scswiki/shared';
import type { Env } from '../env';
import { open } from '../lib/crypto-box';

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

export class QqAuthTransportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'QqAuthTransportError';
  }
}

const origin = 'https://api.bot.qq.com';
const accessTokens = new Map<string, { value: string; expires: number }>();
async function access(appId: string, clientSecret: string, refresh: boolean) {
  const cached = accessTokens.get(appId);
  if (!refresh && cached && cached.expires > Date.now()) return cached.value;
  let response: Response;
  try {
    response = await fetch(origin + '/app/getAppAccessToken', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId, clientSecret }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    throw new QqAuthTransportError('QQ token transport failed', { cause: error });
  }
  if (response.status >= 500 || response.status === 429) {
    throw new QqAuthTransportError(`QQ token HTTP ${response.status}`);
  }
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

export const QQ_PROACTIVE_DISABLED_CODE = 40034105;
export const QQ_QUIET_HOURS_CODE = 40034107;

export const QQ_PROACTIVE_QUOTA_CODES = new Set([
  22009, 304023, 304045, 304046, 304047, 304048, 304049, 304050, 40034100, 40034130,
]);

export const QQ_PROACTIVE_PERMISSION_CODES = new Set([
  11253, 11254, 11281, 11282, 304022, 304024, 40034101, 40034102, 40034104, 40034111, 40054005,
  40054013,
]);

const KEYBOARD_REJECT_CODES = new Set([
  304037, 304038, 305007, 40034029, 40034106, 40034108, 40034109,
]);
const URL_REJECT_CODES = new Set([304003, 40034028, 40034103, 40054010]);
const MARKDOWN_REJECT_CODES = new Set([
  304036, 50037, 50041, 50055, 50056, 50057, 40034011, 40034012, 40034013, 40034124, 40034127,
  40034128,
]);
// Global errors affecting all msg_types (proactive disabled, quiet hours, reply window expired, daily 1000/day proactive quota / rate limits, C2C user reject / permissions)
const NON_FALLBACK_CODES = new Set([
  QQ_PROACTIVE_DISABLED_CODE,
  QQ_QUIET_HOURS_CODE,
  ...QQ_PROACTIVE_QUOTA_CODES,
  ...QQ_PROACTIVE_PERMISSION_CODES,
]);

export type QqProactiveCodeClassification = {
  kind:
    | 'ok'
    | 'proactive_disabled'
    | 'quota_exhausted'
    | 'permission_denied'
    | 'quiet_hours'
    | 'retryable'
    | 'rejected';
  retryable: boolean;
  reason: string;
};

export function classifyQqProactiveCode(code: number): QqProactiveCodeClassification {
  if (code === 0) {
    return { kind: 'ok', retryable: false, reason: '' };
  }
  if (code === QQ_PROACTIVE_DISABLED_CODE) {
    return {
      kind: 'proactive_disabled',
      retryable: false,
      reason: 'proactive_disabled_40034105',
    };
  }
  if (code === QQ_QUIET_HOURS_CODE) {
    return {
      kind: 'quiet_hours',
      retryable: false,
      reason: 'qq_quiet_hours_40034107',
    };
  }
  if (QQ_PROACTIVE_QUOTA_CODES.has(code)) {
    return {
      kind: 'quota_exhausted',
      retryable: false,
      reason: `qq_quota_exhausted_${code}`,
    };
  }
  if (QQ_PROACTIVE_PERMISSION_CODES.has(code)) {
    return {
      kind: 'permission_denied',
      retryable: false,
      reason: `qq_permission_denied_${code}`,
    };
  }
  if ((code >= 500 && code <= 599) || isServer5xxCode(code) || code === 429) {
    return {
      kind: 'retryable',
      retryable: true,
      reason: `qq_code_${code}`,
    };
  }
  return {
    kind: 'rejected',
    retryable: false,
    reason: `qq_rejected_${code}`,
  };
}

export type QqButtonStyle = 0 | 1 | 3 | 4;

export type QqKeyboardButton = {
  id: string;
  render_data: {
    label: string;
    visited_label: string;
    style: QqButtonStyle;
  };
  action:
    | {
        type: 0;
        permission: { type: 2 };
        data: string;
        unsupport_tips: string;
      }
    | {
        type: 2;
        permission: { type: 2 };
        data: string;
        reply: boolean;
        enter: boolean;
        unsupport_tips: string;
      };
};

export type QqKeyboardRow = {
  buttons: QqKeyboardButton[];
};

export type QqKeyboard = {
  content: {
    rows: QqKeyboardRow[];
  };
};

export type Destination = {
  kind: 'groups' | 'users';
  id: string;
  messageId?: string;
  messageRefId?: string;
  canSend?: () => boolean;
};

export class QqDeliveryExpired extends Error {}

export type QqDeliveryTier =
  | 'markdown_links_kb'
  | 'markdown_links'
  | 'markdown_safe_kb'
  | 'markdown_safe'
  | 'plain_safe';

export type QqSmartPayload = {
  botClientId?: string;
  markdownWithLinks?: string;
  markdownSafe?: string;
  keyboardWithLinks?: QqKeyboard;
  keyboardCommandsOnly?: QqKeyboard;
  plainSafe: string;
  initialMsgSeq?: number;
};

export type QqDeliveryResult = {
  code: number;
  tier: QqDeliveryTier;
  fallbackCode?: number;
  msgSeq: number;
};

const REFIDX_PATTERN = /^REFIDX_[A-Za-z0-9+/=_-]{4,256}$/;

export function isValidQqRefIdx(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && REFIDX_PATTERN.test(candidate);
}

type BlockState = {
  urlBlockedUntil: number;
  keyboardBlockedUntil: number;
  markdownBlockedUntil: number;
};
const blockStates = new Map<string, BlockState>();

export function getQqDeliveryBlockState(cacheKey: string, now = Date.now()) {
  const current = blockStates.get(cacheKey);
  if (
    current &&
    current.urlBlockedUntil <= now &&
    current.keyboardBlockedUntil <= now &&
    current.markdownBlockedUntil <= now
  ) {
    blockStates.delete(cacheKey);
    return {
      urlBlockedUntil: 0,
      keyboardBlockedUntil: 0,
      markdownBlockedUntil: 0,
      urlBlocked: false,
      keyboardBlocked: false,
      markdownBlocked: false,
    };
  }
  return {
    urlBlockedUntil: current?.urlBlockedUntil ?? 0,
    keyboardBlockedUntil: current?.keyboardBlockedUntil ?? 0,
    markdownBlockedUntil: current?.markdownBlockedUntil ?? 0,
    urlBlocked: (current?.urlBlockedUntil ?? 0) > now,
    keyboardBlocked: (current?.keyboardBlockedUntil ?? 0) > now,
    markdownBlocked: (current?.markdownBlockedUntil ?? 0) > now,
  };
}

function setBlockState(
  cacheKey: string,
  patch: {
    urlBlockedUntil?: number;
    keyboardBlockedUntil?: number;
    markdownBlockedUntil?: number;
  },
) {
  const prev = blockStates.get(cacheKey) ?? {
    urlBlockedUntil: 0,
    keyboardBlockedUntil: 0,
    markdownBlockedUntil: 0,
  };
  blockStates.set(cacheKey, {
    urlBlockedUntil: Math.max(prev.urlBlockedUntil, patch.urlBlockedUntil ?? 0),
    keyboardBlockedUntil: Math.max(prev.keyboardBlockedUntil, patch.keyboardBlockedUntil ?? 0),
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
    // Token refresh and fallback responses can cross the digest deadline.
    if (to.canSend && !to.canSend()) throw new QqDeliveryExpired();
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
      // A proactive POST has no msg_id/msg_seq dedupe. A lost response may already
      // have delivered, so only retry transport failures on passive replies.
      if (to.messageId && n < 3) {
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
    if (n < 3 && transient && (refresh || to.messageId)) {
      continue;
    }
    return { ok: false, status: res.status, code, errCode, message };
  }
  throw new Error('QQ delivery failed');
}

function buildMarkdownBody(
  markdownContent: string,
  to: Destination,
  seq: number,
  options: { keyboard?: QqKeyboard; messageRefId?: string } = {},
): string {
  // msg_type: 2 MUST NOT include top-level `content` (50037) and markdown.content MUST NOT start with whitespace (50041)
  return JSON.stringify({
    msg_type: 2,
    markdown: { content: markdownContent },
    ...(options.keyboard ? { keyboard: options.keyboard } : {}),
    ...(options.messageRefId ? { message_reference: { message_id: options.messageRefId } } : {}),
    ...(to.messageId ? { msg_id: to.messageId, msg_seq: seq } : {}),
  });
}

function buildPlainBody(
  plainContent: string,
  to: Destination,
  seq: number,
  options: { messageRefId?: string } = {},
): string {
  return JSON.stringify({
    msg_type: 0,
    content: plainContent,
    ...(options.messageRefId ? { message_reference: { message_id: options.messageRefId } } : {}),
    ...(to.messageId ? { msg_id: to.messageId, msg_seq: seq } : {}),
  });
}

function primaryErrorCode(outcome: Extract<SendOutcome, { ok: false }>): number {
  return outcome.code || outcome.errCode || outcome.status;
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
  if (outcome.status >= 500 || isServer5xxCode(outcome.code) || isServer5xxCode(outcome.errCode))
    return primaryErrorCode(outcome);
  const matched = findMatchingCode(outcome, NON_FALLBACK_CODES);
  if (matched !== undefined) return matched;
  if (
    outcome.status === 429 ||
    /频率|限流|配额|限额|超限|未开通|无权限|rate\s*limit|too\s*many|quota/i.test(outcome.message)
  ) {
    return primaryErrorCode(outcome);
  }
  if (outcome.status === 401 && outcome.code === undefined && outcome.errCode === undefined) {
    return 401;
  }
  return undefined;
}

function isKeyboardRejectedOutcome(
  outcome: Extract<SendOutcome, { ok: false }>,
): number | undefined {
  const matched = findMatchingCode(outcome, KEYBOARD_REJECT_CODES);
  if (matched !== undefined) return matched;
  if (/keyboard|button|按钮|键盘/i.test(outcome.message)) return primaryErrorCode(outcome);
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
  if (
    /markdown|模板/i.test(outcome.message) &&
    !/url|链接|域名|keyboard|button|按钮|键盘/i.test(outcome.message)
  ) {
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

function assertCommandsOnlyKeyboard(keyboard: QqKeyboard) {
  for (let r = 0; r < keyboard.content.rows.length; r++) {
    const row = keyboard.content.rows[r]!;
    for (let b = 0; b < row.buttons.length; b++) {
      const btn = row.buttons[b]!;
      if (btn.action.type !== 2) {
        throw new QqUnsafeError(`$.keyboard.content.rows[${r}].buttons[${b}].action.type`, [
          'scheme',
        ]);
      }
    }
  }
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
  const kbLinks =
    payload.keyboardWithLinks && payload.keyboardWithLinks.content.rows.length > 0
      ? payload.keyboardWithLinks
      : undefined;
  const kbSafe =
    payload.keyboardCommandsOnly && payload.keyboardCommandsOnly.content.rows.length > 0
      ? payload.keyboardCommandsOnly
      : undefined;

  if (kbSafe !== undefined) {
    assertCommandsOnlyKeyboard(kbSafe);
  }
  if (mdSafe !== undefined || kbSafe !== undefined) {
    assertQqSafe({
      ...(mdSafe !== undefined ? { markdown: mdSafe } : {}),
      ...(kbSafe !== undefined ? { keyboard: kbSafe } : {}),
    });
  }

  const cacheKey = payload.botClientId || appId;
  const state = getQqDeliveryBlockState(cacheKey);
  let urlBlocked = state.urlBlocked;
  let keyboardBlocked = state.keyboardBlocked;
  let markdownBlocked = state.markdownBlocked;
  let useMessageRef =
    to.messageId && isValidQqRefIdx(to.messageRefId) ? to.messageRefId : undefined;
  let seq = payload.initialMsgSeq ?? 1;
  let fallbackCode: number | undefined;
  let pendingUrlBlock = false;
  let pendingKeyboardBlock = false;
  let pendingMarkdownBlock = false;

  const resultOf = (code: number, tier: QqDeliveryTier): QqDeliveryResult => ({
    code,
    tier,
    ...(fallbackCode !== undefined ? { fallbackCode } : {}),
    msgSeq: seq,
  });

  const attemptTier = async (
    hasKeyboard: boolean,
    buildBody: (currentSeq: number, refId: string | undefined) => string,
  ): Promise<SendOutcome> => {
    const firstOutcome = await postMessageWithRetry(
      appId,
      secret,
      to,
      buildBody(seq, useMessageRef),
    );
    if (firstOutcome.ok || !useMessageRef) {
      return firstOutcome;
    }
    // Strip message_reference automatically on ANY 4xx failure so it can never block delivery
    useMessageRef = undefined;
    if (
      isFallbackEligible4xx(firstOutcome) &&
      isNonFallbackOutcome(firstOutcome) === undefined &&
      (!hasKeyboard || isKeyboardRejectedOutcome(firstOutcome) === undefined) &&
      isUrlRejectedOutcome(firstOutcome) === undefined &&
      isMarkdownRejectedOutcome(firstOutcome) === undefined &&
      /reference|ref_idx|msg_idx|引用/i.test(firstOutcome.message)
    ) {
      fallbackCode = primaryErrorCode(firstOutcome);
      seq += 1;
      return postMessageWithRetry(appId, secret, to, buildBody(seq, undefined));
    }
    return firstOutcome;
  };

  // Tier 1A: Native QQ Markdown WITH clickable links + interactive inline keyboard (including URL CTA)
  if (!markdownBlocked && !urlBlocked && !keyboardBlocked && mdLinks && kbLinks) {
    const outcome = await attemptTier(true, (s, refId) =>
      buildMarkdownBody(mdLinks, to, s, { keyboard: kbLinks, messageRefId: refId }),
    );
    if (outcome.ok) {
      return resultOf(0, 'markdown_links_kb');
    }

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_links_kb');
    }

    const kbCode = isKeyboardRejectedOutcome(outcome);
    if (kbCode !== undefined) {
      setBlockState(cacheKey, { keyboardBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      keyboardBlocked = true;
      fallbackCode = kbCode;
      seq += 1;
    } else {
      const urlCode = isUrlRejectedOutcome(outcome);
      if (urlCode !== undefined) {
        setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
        urlBlocked = true;
        fallbackCode = urlCode;
        seq += 1;
      } else {
        const mdCode = isMarkdownRejectedOutcome(outcome);
        if (mdCode !== undefined) {
          setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
          markdownBlocked = true;
          fallbackCode = mdCode;
          seq += 1;
        } else if (isFallbackEligible4xx(outcome)) {
          keyboardBlocked = true;
          pendingKeyboardBlock = true;
          fallbackCode = primaryErrorCode(outcome);
          seq += 1;
        } else {
          return resultOf(primaryErrorCode(outcome), 'markdown_links_kb');
        }
      }
    }
  }

  // Tier 1B: Native QQ Markdown WITH clickable https://scswiki.com/... links (no keyboard)
  if (!markdownBlocked && !urlBlocked && mdLinks) {
    const outcome = await attemptTier(false, (s, refId) =>
      buildMarkdownBody(mdLinks, to, s, { messageRefId: refId }),
    );
    if (outcome.ok) {
      if (pendingKeyboardBlock) {
        setBlockState(cacheKey, { keyboardBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      }
      return resultOf(0, 'markdown_links');
    }
    pendingKeyboardBlock = false;

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_links');
    }

    const urlCode = isUrlRejectedOutcome(outcome);
    if (urlCode !== undefined) {
      setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      urlBlocked = true;
      fallbackCode = urlCode;
      seq += 1;
    } else {
      const mdCode = isMarkdownRejectedOutcome(outcome);
      if (mdCode !== undefined) {
        setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
        markdownBlocked = true;
        fallbackCode = mdCode;
        seq += 1;
      } else if (isFallbackEligible4xx(outcome)) {
        urlBlocked = true;
        pendingUrlBlock = true;
        fallbackCode = primaryErrorCode(outcome);
        seq += 1;
      } else {
        return resultOf(primaryErrorCode(outcome), 'markdown_links');
      }
    }
  }

  // Tier 2A: Safe QQ Markdown + command-only keyboard (ZERO URLs anywhere, assertQqSafe-verified)
  if (!markdownBlocked && !keyboardBlocked && mdSafe && kbSafe) {
    const outcome = await attemptTier(true, (s, refId) =>
      buildMarkdownBody(mdSafe, to, s, { keyboard: kbSafe, messageRefId: refId }),
    );
    if (outcome.ok) {
      if (pendingUrlBlock) {
        setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      }
      return resultOf(0, 'markdown_safe_kb');
    }

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_safe_kb');
    }

    const kbCode = isKeyboardRejectedOutcome(outcome);
    if (kbCode !== undefined) {
      setBlockState(cacheKey, { keyboardBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      keyboardBlocked = true;
      fallbackCode = kbCode;
      seq += 1;
    } else {
      const mdCode = isMarkdownRejectedOutcome(outcome);
      if (mdCode !== undefined) {
        setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
        markdownBlocked = true;
        fallbackCode = mdCode;
        seq += 1;
      } else if (isFallbackEligible4xx(outcome)) {
        keyboardBlocked = true;
        pendingKeyboardBlock = true;
        fallbackCode = primaryErrorCode(outcome);
        seq += 1;
      } else {
        return resultOf(primaryErrorCode(outcome), 'markdown_safe_kb');
      }
    }
  }

  // Tier 2B: Safe QQ Markdown with ZERO URLs/domains and NO keyboard (assertQqSafe-verified)
  if (!markdownBlocked && mdSafe) {
    const outcome = await attemptTier(false, (s, refId) =>
      buildMarkdownBody(mdSafe, to, s, { messageRefId: refId }),
    );
    if (outcome.ok) {
      if (pendingUrlBlock) {
        setBlockState(cacheKey, { urlBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      }
      if (pendingKeyboardBlock) {
        setBlockState(cacheKey, { keyboardBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      }
      return resultOf(0, 'markdown_safe');
    }
    pendingUrlBlock = false;
    pendingKeyboardBlock = false;

    const nonFallback = isNonFallbackOutcome(outcome);
    if (nonFallback !== undefined) {
      return resultOf(nonFallback, 'markdown_safe');
    }

    const mdCode = isMarkdownRejectedOutcome(outcome);
    if (mdCode !== undefined) {
      setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
      markdownBlocked = true;
      fallbackCode = mdCode;
      seq += 1;
    } else if (isFallbackEligible4xx(outcome)) {
      markdownBlocked = true;
      pendingMarkdownBlock = true;
      fallbackCode = primaryErrorCode(outcome);
      seq += 1;
    } else {
      return resultOf(primaryErrorCode(outcome), 'markdown_safe');
    }
  }

  // Tier 3: Plain-text fallback (msg_type: 0, assertQqSafe-verified)
  const outcome = await attemptTier(false, (s, refId) =>
    buildPlainBody(payload.plainSafe, to, s, { messageRefId: refId }),
  );
  if (outcome.ok) {
    if (pendingMarkdownBlock) {
      setBlockState(cacheKey, { markdownBlockedUntil: Date.now() + QQ_BLOCK_CACHE_TTL_MS });
    }
    return resultOf(0, 'plain_safe');
  }
  return resultOf(primaryErrorCode(outcome), 'plain_safe');
}

export function sendQqProactiveGroup(
  appId: string,
  secret: string,
  groupOpenId: string,
  payload: QqSmartPayload,
  canSend?: () => boolean,
) {
  return sendQqSmart(appId, secret, { kind: 'groups', id: groupOpenId, canSend }, payload);
}

export type QqProactiveClientCredentials = {
  id: string;
  qqAppId?: string | null;
  qq_app_id?: string | null;
  qqAppSecretEnc?: string | null;
  qq_app_secret_enc?: string | null;
};

export async function sendQqProactiveUser(
  ctx: { env: Env },
  client: QqProactiveClientCredentials,
  userOpenId: string,
  content: string | QqSmartPayload,
  canSend?: () => boolean,
): Promise<QqDeliveryResult>;
export async function sendQqProactiveUser(
  appId: string,
  secret: string,
  userOpenId: string,
  content: string | QqSmartPayload,
  canSend?: () => boolean,
): Promise<QqDeliveryResult>;
export async function sendQqProactiveUser(
  ctxOrAppId: { env: Env } | string,
  clientOrSecret: QqProactiveClientCredentials | string,
  userOpenId: string,
  content: string | QqSmartPayload,
  canSend?: () => boolean,
): Promise<QqDeliveryResult> {
  let appId: string;
  let secret: string;
  let botClientId: string | undefined;

  if (typeof ctxOrAppId === 'string') {
    appId = ctxOrAppId;
    secret = clientOrSecret as string;
  } else {
    const client = clientOrSecret as QqProactiveClientCredentials;
    const resolvedAppId = client.qqAppId ?? client.qq_app_id;
    const resolvedSecretEnc = client.qqAppSecretEnc ?? client.qq_app_secret_enc;
    if (!resolvedAppId || !resolvedSecretEnc) {
      throw new Error('Missing QQ Official client credentials');
    }
    appId = resolvedAppId;
    botClientId = client.id;
    secret = open(ctxOrAppId.env, resolvedSecretEnc, `bot_clients:${client.id}:qq_app_secret_enc`);
  }

  const payload: QqSmartPayload =
    typeof content === 'string'
      ? { ...(botClientId ? { botClientId } : {}), plainSafe: content }
      : { ...(botClientId && !content.botClientId ? { botClientId } : {}), ...content };

  return sendQqSmart(appId, secret, { kind: 'users', id: userOpenId, canSend }, payload);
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
    const refId = to.messageId && isValidQqRefIdx(to.messageRefId) ? to.messageRefId : undefined;
    const outcome = await postMessageWithRetry(
      appId,
      secret,
      to,
      buildPlainBody(contentOrPayload, to, 1, { messageRefId: refId }),
    );
    return outcome.ok ? 0 : primaryErrorCode(outcome);
  }
  return sendQqSmart(appId, secret, to, contentOrPayload);
}
