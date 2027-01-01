import { z } from 'zod';

export type OneBotTextSegment = {
  type: 'text';
  data: { text: string };
};

export type OneBotAtSegment = {
  type: 'at';
  data: { qq: string };
};

export type OneBotSegment = OneBotTextSegment | OneBotAtSegment;

export type OneBotClientConfig = {
  baseUrl: string;
  accessToken?: string;
  timeoutMs?: number;
};

export type OneBotDeliveryOutcome =
  | { ok: true; retcode: 0; messageId?: string }
  | {
      ok: false;
      status: number;
      retcode?: number;
      retryable: boolean;
      reason: string;
    };

const NUMERIC_QQ_ID_PATTERN = /^[1-9]\d{4,14}$/;

const onebotResponseSchema = z.object({
  status: z.string().optional(),
  retcode: z.number().int().optional(),
  data: z
    .object({
      message_id: z.union([z.number(), z.string()]).optional(),
    })
    .nullable()
    .optional(),
  message: z.string().optional(),
  wording: z.string().optional(),
});

/**
 * Strictly validates a numeric QQ user or group identifier.
 * Rejects "all", "0", negative values, openids, whitespace, and any CQ syntax.
 */
export function isValidQqNumericId(candidate: unknown): candidate is string {
  return typeof candidate === 'string' && NUMERIC_QQ_ID_PATTERN.test(candidate);
}

/**
 * Escapes raw text for OneBot v11 CQ string representation (defense-in-depth helper).
 * Note: Outgoing OneBot calls MUST always use structured segment arrays (`OneBotSegment[]`),
 * never raw CQ string concatenation.
 */
export function escapeCqCodeText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/\[/g, '&#91;')
    .replace(/\]/g, '&#93;')
    .replace(/,/g, '&#44;');
}

/**
 * Sanitizes untrusted single-line user fields (submission titles, display names) for QQ display:
 * - Strips ASCII/Unicode control characters, line breaks, and bidi overrides
 * - Neutralizes `[CQ:` prefixes to full-width `［CQ:` so non-compliant bridges cannot parse CQ codes
 * - Truncates cleanly by Unicode code points
 */
export function sanitizeOneBotInlineText(raw: string, maxChars = 80): string {
  const cleaned = raw
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g,
      ' ',
    )
    .replace(/\[(?=\s*cq\s*:)/giu, '［')
    .replace(/\s+/g, ' ')
    .trim();
  const points = [...cleaned];
  if (points.length <= maxChars) return cleaned;
  return points.slice(0, Math.max(1, maxChars - 1)).join('') + '…';
}

export function onebotText(text: string): OneBotTextSegment {
  return {
    type: 'text',
    data: { text },
  };
}

/**
 * Builds a validated OneBot v11 `at` segment. Never permits `qq: "all"`.
 */
export function onebotAt(qq: string): OneBotAtSegment {
  if (!isValidQqNumericId(qq)) {
    throw new Error('Invalid OneBot numeric QQ identifier for at segment');
  }
  return {
    type: 'at',
    data: { qq },
  };
}

function toSafeJsonId(numericId: string): number | string {
  const asNum = Number(numericId);
  return Number.isSafeInteger(asNum) ? asNum : numericId;
}

async function postOneBotAction(
  config: OneBotClientConfig,
  action: 'send_group_msg' | 'send_private_msg',
  payload: Record<string, unknown>,
): Promise<OneBotDeliveryOutcome> {
  const base = config.baseUrl.trim().replace(/\/+$/, '');
  if (!base) {
    return {
      ok: false,
      status: 0,
      retryable: false,
      reason: 'not_configured',
    };
  }

  const endpoint = `${base}/${action}`;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (config.accessToken) {
    headers.authorization = `Bearer ${config.accessToken}`;
  }

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeoutMs ?? 8_000),
    });
  } catch {
    return {
      ok: false,
      status: 0,
      retryable: true,
      reason: 'network_error',
    };
  }

  const rawJson: unknown = await res.json().catch(() => null);
  const parsed = onebotResponseSchema.safeParse(rawJson);
  const retcode = parsed.success ? parsed.data.retcode : undefined;
  const apiStatus = parsed.success ? parsed.data.status : undefined;

  if (res.ok && (retcode === 0 || (retcode === undefined && apiStatus === 'ok'))) {
    const rawMsgId = parsed.success ? parsed.data.data?.message_id : undefined;
    return {
      ok: true,
      retcode: 0,
      ...(rawMsgId !== undefined ? { messageId: String(rawMsgId) } : {}),
    };
  }

  const isRateLimitedOr5xx = res.status === 429 || res.status >= 500;
  return {
    ok: false,
    status: res.status,
    ...(retcode !== undefined ? { retcode } : {}),
    retryable: isRateLimitedOr5xx,
    reason: isRateLimitedOr5xx ? `http_${res.status}` : `gateway_rejected_${retcode ?? res.status}`,
  };
}

export async function sendOneBotGroupMsg(
  config: OneBotClientConfig,
  groupId: string,
  message: readonly OneBotSegment[],
): Promise<OneBotDeliveryOutcome> {
  if (!isValidQqNumericId(groupId)) {
    return {
      ok: false,
      status: 0,
      retryable: false,
      reason: 'invalid_group_id',
    };
  }
  if (message.length === 0) {
    return {
      ok: false,
      status: 0,
      retryable: false,
      reason: 'empty_message',
    };
  }
  for (const seg of message) {
    if (seg.type === 'at' && !isValidQqNumericId(seg.data.qq)) {
      return {
        ok: false,
        status: 0,
        retryable: false,
        reason: 'invalid_at_target',
      };
    }
  }
  return postOneBotAction(config, 'send_group_msg', {
    group_id: toSafeJsonId(groupId),
    message,
  });
}

export async function sendOneBotPrivateMsg(
  config: OneBotClientConfig,
  userId: string,
  message: readonly OneBotSegment[],
): Promise<OneBotDeliveryOutcome> {
  if (!isValidQqNumericId(userId)) {
    return {
      ok: false,
      status: 0,
      retryable: false,
      reason: 'invalid_user_id',
    };
  }
  if (message.length === 0) {
    return {
      ok: false,
      status: 0,
      retryable: false,
      reason: 'empty_message',
    };
  }
  for (const seg of message) {
    if (seg.type === 'at') {
      return {
        ok: false,
        status: 0,
        retryable: false,
        reason: 'at_not_allowed_in_private',
      };
    }
  }
  return postOneBotAction(config, 'send_private_msg', {
    user_id: toSafeJsonId(userId),
    message,
  });
}
