import { z } from 'zod';
import { type BotCommand, type BotOutputMode, botCommandRequestSchema } from './bot';
import { countSchema, idSchema, timestampSchema } from './common';
import { bindCodeSchema } from './profile';
import { leaderboardScopes } from './leaderboard';
import { semesterKeySchema } from './submissions';

export const botScopes = ['bot:read', 'bot:ask', 'bot:bind'] as const;
export type BotScope = (typeof botScopes)[number];

// ----- Requests -----
const { messageId, externalUserId, externalUserKind, externalGroupId, outputMode } =
  botCommandRequestSchema.shape;
const caller = { externalUserId, externalUserKind, externalGroupId };
// GET endpoints carry the caller in the query so that the signature covers it. A missing
// externalGroupId means a private chat.
const callerQuery = { ...caller, outputMode };
const searchLimit = z.coerce.number().int().min(1).max(5).default(3);

/** GET /bot/materials; `q` is a keyword or a code such as #M-OS */
export const botMaterialsQuerySchema = z.object({
  q: z.string().trim().min(1).max(40),
  limit: searchLimit,
  ...callerQuery,
});
/** GET /bot/events */
export const botEventsQuerySchema = z.object({
  q: z.string().trim().max(40).default(''),
  limit: searchLimit,
  ...callerQuery,
});
/** GET /bot/page-lookup */
export const botPageLookupQuerySchema = botMaterialsQuerySchema;
/** GET /bot/leaderboard */
export const botLeaderboardQuerySchema = z.object({
  scope: z.enum(leaderboardScopes).default('semester'),
  semester: semesterKeySchema.optional(),
  ...callerQuery,
});
/** GET /bot/qq-binding */
export const botQqBindingQuerySchema = z.object(callerQuery);
/** POST /bot/qq-binding. The code is compared after NFKC and upper-casing. */
export const botBindRequestSchema = z
  .object({
    code: z
      .string()
      .max(64)
      .transform((value) => value.normalize('NFKC').trim().toUpperCase())
      .pipe(bindCodeSchema),
    messageId,
    ...caller,
    outputMode,
  })
  .strict();
/** POST /bot/qq-binding/unbind */
export const botUnbindRequestSchema = botBindRequestSchema.omit({ code: true });
/** POST /bot/ask */
export const botAskRequestSchema = z
  .object({ question: z.string().trim().min(2).max(200), messageId, ...caller, outputMode })
  .strict();

// ----- Responses -----
const meta = z.object({
  requestId: idSchema,
  generatedAt: timestampSchema,
  total: countSchema,
  truncated: z.boolean(),
  degraded: z.boolean(),
  notices: z.array(z.string()).max(3),
});
function envelopeOf<C extends BotCommand, M extends BotOutputMode, T extends z.ZodTypeAny>(
  command: C,
  mode: M,
  item: T,
) {
  return z.object({
    command: z.literal(command),
    outputMode: z.literal(mode),
    text: z.string().min(1),
    items: z.array(item),
    meta,
  });
}
// Safe items are strict: a link key in safe mode is an error, not something to drop silently.
function responseOf<C extends BotCommand, S extends z.ZodRawShape, Q extends z.ZodRawShape>(
  command: C,
  standard: z.ZodObject<S>,
  safe: z.ZodObject<Q>,
) {
  return z.discriminatedUnion('outputMode', [
    envelopeOf(command, 'standard', standard),
    envelopeOf(command, 'qq_official_safe', safe.strict()),
  ]);
}
const url = z.string().url();
const place = z.object({ breadcrumb: z.string(), searchCode: z.string() });

const material = place.extend({
  title: z.string(),
  course: z.string(),
  format: z.string(),
  sizeLabel: z.string(),
});
export const botMaterialsResponseSchema = responseOf(
  'materials',
  material.extend({ url }),
  material,
);

const event = place.extend({
  title: z.string(),
  kind: z.string(),
  topic: z.string(),
  schedule: z.string(),
  needsReview: z.boolean(),
});
export const botEventsResponseSchema = responseOf(
  'events',
  event.extend({ url, officialUrl: url.nullable() }), // most event pages have no official address
  event,
);

const page = place.extend({ title: z.string(), summary: z.string() });
export const botPageLookupResponseSchema = responseOf('page_lookup', page.extend({ url }), page);

const ranked = z.object({
  rank: z.number().int().min(1),
  displayName: z.string(),
  points: z.number().int(),
});
export const botLeaderboardResponseSchema = responseOf('leaderboard', ranked, ranked);

const binding = z.object({
  displayName: z.string(),
  totalPoints: z.number().int(),
  semester: semesterKeySchema,
  semesterPoints: z.number().int(),
  semesterRank: z.number().int().min(1).nullable(), // null without points this semester
  pendingSubmissions: countSchema,
});
export const botQqBindingResponseSchema = responseOf(
  'qq_binding',
  binding.extend({ url }),
  binding.extend({ breadcrumb: z.string() }),
);

const bound = z.object({ displayName: z.string() });
export const botBindResponseSchema = responseOf('bind', bound, bound);

const nothing = z.object({});
export const botUnbindResponseSchema = responseOf('unbind', nothing, nothing);
export const botHelpResponseSchema = responseOf('help', nothing, nothing);

const source = place.extend({ title: z.string() });
export const botAskResponseSchema = responseOf('ask', source.extend({ url }), source);

/** POST /bot/command answers with the envelope of the command it resolved. */
export const botCommandResponseSchema = z.union([
  botMaterialsResponseSchema,
  botEventsResponseSchema,
  botPageLookupResponseSchema,
  botLeaderboardResponseSchema,
  botQqBindingResponseSchema,
  botBindResponseSchema,
  botUnbindResponseSchema,
  botAskResponseSchema,
  botHelpResponseSchema,
]);
export type BotCommandResponse = z.infer<typeof botCommandResponseSchema>;

/** `error.details` of every bot error; the sentence can be sent as it is. */
export const botErrorDetailsSchema = z.object({ text: z.string().min(1) });

// ----- Webhooks (B3.9, B3.10) -----
/**
 * POST /webhooks/qq-official/:botClientId, `op: 13`. The character sets matter: the answer signs these
 * values with the key that authenticates events, so nothing that looks like an event may pass.
 */
export const qqOfficialValidationSchema = z.object({
  op: z.literal(13),
  d: z.object({
    plain_token: z.string().regex(/^[A-Za-z0-9]{8,64}$/),
    event_ts: z.string().regex(/^\d{10}$/),
  }),
});
export const qqOfficialValidationResponseSchema = z.object({
  plain_token: z.string(),
  signature: z.string().regex(/^[0-9a-f]{128}$/),
});
/** Answer to `op: 0` */
export const qqOfficialAckSchema = z.object({ op: z.literal(12) });

/** Body that is sent to `webhook_url` of a bot client */
export const botWebhookEventSchema = z.object({
  id: idSchema,
  type: z.literal('submission.approved'),
  createdAt: timestampSchema,
  data: z.object({
    externalUserIds: z.array(z.string()),
    displayName: z.string(),
    title: z.string(),
    points: z.number().int(),
    text: z.string(),
  }),
});
export type BotWebhookEvent = z.infer<typeof botWebhookEventSchema>;
