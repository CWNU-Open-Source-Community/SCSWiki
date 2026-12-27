import { z } from 'zod';
import { accessTokenKinds, tokenScopes } from '../enums';
import {
  countSchema,
  idSchema,
  listOf,
  okResponseSchema,
  pageQuery,
  timestampSchema,
} from './common';
import { bindCodeAlphabet } from './profile';
import { semesterKeySchema } from './submissions';

export const TOKEN_PATTERN = /^scs_pat_[A-Za-z0-9_-]{43}$/;
export const plaintextTokenSchema = z.string().regex(TOKEN_PATTERN);
export type TokenScope = (typeof tokenScopes)[number];

// Only these two sets exist, always in this order. Write without read is not a scope.
export const scopeSetSchema = z.union([
  z.tuple([z.literal('contribute:read')]),
  z.tuple([z.literal('contribute:read'), z.literal('contribute:write')]),
]);

// Reported by the client and never trusted: shown as plain text and labelled as self-reported.
export const clientOsList = ['macos', 'windows', 'linux', 'other'] as const;
export const clientInfoSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/),
    version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/),
    os: z.enum(clientOsList),
  })
  .strict();
export type ClientInfo = z.infer<typeof clientInfoSchema>;

/** Accepts 'abcd-efgh', 'ABCD EFGH' and 'ABCDEFGH'; the output is always 'ABCDEFGH'. */
export const userCodeSchema = z
  .string()
  .max(32)
  .transform((value) => value.normalize('NFKC').toUpperCase().replace(/[\s-]/g, ''))
  .pipe(z.string().regex(new RegExp(`^[${bindCodeAlphabet}]{8}$`)));

/** POST /auth/device/start */
export const deviceStartRequestSchema = z
  .object({ client: clientInfoSchema, scopes: scopeSetSchema })
  .strict();
export const deviceStartResponseSchema = z.object({
  deviceCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  userCode: z.string().regex(new RegExp(`^[${bindCodeAlphabet}]{4}-[${bindCodeAlphabet}]{4}$`)),
  verificationUri: z.string().url(),
  verificationUriComplete: z.string().url(),
  expiresInSeconds: countSchema, // 600
  intervalSeconds: countSchema, // 5
});

/** POST /auth/device/poll */
export const devicePollRequestSchema = z
  .object({ deviceCode: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
  .strict();
export const devicePollResponseSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), intervalSeconds: countSchema }),
  z.object({ status: z.literal('slow_down'), intervalSeconds: countSchema }),
  z.object({ status: z.literal('denied') }),
  z.object({ status: z.literal('expired') }), // unknown, expired, or already collected
  z.object({
    status: z.literal('approved'),
    token: plaintextTokenSchema, // returned exactly once
    tokenId: idSchema,
    scopes: scopeSetSchema,
    expiresAt: timestampSchema.nullable(),
  }),
]);

/** POST /auth/device/inspect */
export const deviceInspectRequestSchema = z.object({ userCode: userCodeSchema }).strict();
export const deviceInspectResponseSchema = z.object({
  client: clientInfoSchema,
  requestedScopes: scopeSetSchema,
  sameNetwork: z.boolean(), // the CLI and this browser share one public address
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
  tokenExpiresInDays: countSchema, // 90
});

/** POST /auth/device/authorize or /auth/device/approve */
export const deviceAuthorizeRequestSchema = z
  .object({ userCode: userCodeSchema, scopes: scopeSetSchema })
  .strict();
export const deviceAuthorizeResponseSchema = okResponseSchema;
/** POST /auth/device/deny */
export const deviceDenyRequestSchema = deviceInspectRequestSchema;
export const deviceDenyResponseSchema = okResponseSchema;

/** POST /auth/token/revoke; request emptyRequestSchema, Bearer only */
export const revokeOwnTokenResponseSchema = okResponseSchema;

/** GET /me/tokens */
export const accessTokenSchema = z.object({
  id: idSchema,
  name: z.string(),
  kind: z.enum(accessTokenKinds),
  tokenPrefix: z.string(),
  scopes: scopeSetSchema,
  clientInfo: clientInfoSchema.nullable(),
  status: z.enum(['active', 'expired', 'revoked']),
  lastUsedAt: timestampSchema.nullable(),
  expiresAt: timestampSchema.nullable(),
  revokedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
});
export type AccessToken = z.infer<typeof accessTokenSchema>;
export const tokensQuerySchema = z.object(pageQuery);
export const tokensResponseSchema = listOf(accessTokenSchema).extend({
  activeCount: countSchema,
  activeLimit: countSchema, // 10
});

/** POST /me/tokens or /account/tokens */
export const tokenLifetimes = [7, 30, 90, 365] as const;
export const createTokenRequestSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(/^[^\p{Cc}\p{Cf}<>]*$/u),
    scopes: scopeSetSchema,
    expiresInDays: z
      .union([z.literal(7), z.literal(30), z.literal(90), z.literal(365)])
      .nullable()
      .default(90),
  })
  .strict();
export const createTokenResponseSchema = z.object({
  token: plaintextTokenSchema, // returned exactly once
  accessToken: accessTokenSchema,
});
/** DELETE /me/tokens/:id */
export const deleteTokenResponseSchema = okResponseSchema;

/** GET /me/whoami, Bearer only. The role is left out on purpose: tokens have none. */
export const whoamiResponseSchema = z.object({
  user: z.object({
    handle: z.string(),
    displayName: z.string(),
    isReviewOnly: z.boolean().optional(),
    totalPoints: z.number().int(),
    semester: semesterKeySchema,
    semesterPoints: z.number().int(),
  }),
  token: accessTokenSchema.pick({
    id: true,
    name: true,
    kind: true,
    tokenPrefix: true,
    scopes: true,
    expiresAt: true,
  }),
});
export const maxActiveTokens = 10;
export const deviceTokenDays = 90;
