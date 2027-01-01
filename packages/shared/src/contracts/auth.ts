import { z } from 'zod';
import { userRoles } from '../enums';
import {
  countSchema,
  idSchema,
  listOf,
  noteText,
  okResponseSchema,
  timestampSchema,
  uuidSchema,
} from './common';
import { oauthReturnCodes } from '../error-codes';

export const identityProviders = ['email', 'github', 'google'] as const;
export const oauthProviders = ['github', 'google'] as const;
export const authMethods = ['email_otp', 'password', 'github', 'google'] as const;
export const gitAttributions = ['alias', 'github'] as const;
export const userBadges = ['legacy_contributor'] as const;
export const claimEvidences = ['verified_email', 'github_noreply_id', 'admin_review'] as const;
export const claimStatuses = ['pending', 'verified', 'rejected', 'revoked'] as const;
export const oauthReturnStatuses = ['ok', 'link_required', 'merge_available', 'error'] as const;

export const oauthProviderSchema = z.enum(oauthProviders);

// NFKC, trimmed, lower-case; no plus or dot folding. Same form as user_identities.email_normalized.
export const emailSchema = z
  .string()
  .max(320)
  .transform((value) => value.normalize('NFKC').trim().toLowerCase())
  .pipe(z.string().email().max(254));

// Browsers drop tabs and line breaks from a URL, so '/<tab>/evil.example' would leave the site.
export const returnToSchema = z
  .string()
  .max(500)
  .regex(/^\/(?!\/)[^\\\u0000-\u0020\u007f]*$/);

// ----- Session -----
export const sessionUserSchema = z.object({
  id: idSchema,
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().url().nullable(),
  role: z.enum(userRoles),
  isReviewOnly: z.boolean().optional(),
  qqGroupNotifyEnabled: z.boolean().optional(),
  hasPassword: z.boolean(),
  totalPoints: z.number().int(),
  gitAttribution: z.enum(gitAttributions),
  badges: z.array(z.enum(userBadges)),
});
export type SessionUser = z.infer<typeof sessionUserSchema>;

const authenticatedSession = z.object({
  authenticated: z.literal(true),
  csrfToken: z.string().min(1),
  user: sessionUserSchema,
  session: z.object({
    id: idSchema,
    authMethod: z.enum(authMethods),
    authenticatedAt: timestampSchema,
    expiresAt: timestampSchema,
  }),
});
const anonymousSession = z.object({
  authenticated: z.literal(false),
  csrfToken: z.null(),
  user: z.null(),
  session: z.null(),
});
/** GET /auth/session */
export const sessionResponseSchema = z.discriminatedUnion('authenticated', [
  authenticatedSession,
  anonymousSession,
]);
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

/** GET /auth/providers */
export const authProvidersResponseSchema = z.object({
  items: z.array(
    z.object({ id: z.enum(identityProviders), label: z.string(), available: z.boolean() }),
  ),
});

// ----- Email code -----
/** POST /auth/email/request */
export const emailRequestSchema = z
  .object({
    purpose: z.enum(['login', 'link_email', 'step_up']),
    email: emailSchema.optional(), // step_up uses the account's own address
  })
  .strict()
  .refine((value) => value.purpose === 'step_up' || value.email !== undefined, {
    path: ['email'],
    message: '请填写邮箱',
  });
export const emailRequestResponseSchema = z.object({
  challengeId: uuidSchema,
  expiresInSeconds: countSchema,
  resendAfterSeconds: countSchema,
});

/** POST /auth/email/verify */
export const emailVerifyRequestSchema = z
  .object({ challengeId: uuidSchema, code: z.string().regex(/^\d{6}$/) })
  .strict();

export const identitySchema = z.object({
  id: idSchema,
  provider: z.enum(identityProviders),
  label: z.string(),
  linkedAt: timestampSchema,
  lastUsedAt: timestampSchema.nullable(),
  canUnlink: z.boolean(),
});
export type Identity = z.infer<typeof identitySchema>;
export const identityResponseSchema = z.object({ identity: identitySchema });

export const emailLoginResponseSchema = authenticatedSession.extend({
  isNewUser: z.boolean(),
  linkedProvider: z.enum(identityProviders).nullable(),
});
export const stepUpResponseSchema = z.object({ authenticatedAt: timestampSchema });
/** One response shape per purpose of the challenge: login, link_email, step_up. */
export const emailVerifyResponseSchema = z.union([
  emailLoginResponseSchema,
  identityResponseSchema,
  stepUpResponseSchema,
]);

// `details` of 409 identity_in_use and 409 link_required
export const identityInUseDetailsSchema = z.object({ mergeAvailable: z.boolean() });
export const linkRequiredDetailsSchema = z.object({
  providers: z.array(z.enum(identityProviders)),
});

// ----- Password -----
/** POST /auth/password/login; the response is sessionResponseSchema */
export const passwordLoginRequestSchema = z
  .object({ email: emailSchema, password: z.string().min(1).max(128) })
  .strict();
/** PUT /auth/password */
export const setPasswordRequestSchema = z
  .object({ newPassword: z.string().min(10).max(128) })
  .strict();
export const setPasswordResponseSchema = z.object({
  hasPassword: z.literal(true),
  revokedSessions: countSchema,
});
/** DELETE /auth/password */
export const deletePasswordResponseSchema = z.object({ hasPassword: z.literal(false) });

// ----- OAuth, link, merge -----
/** POST /auth/oauth/:provider/start */
export const oauthStartRequestSchema = z
  .object({ intent: z.enum(['login', 'link']), returnTo: returnToSchema.optional() })
  .strict();
export const oauthStartResponseSchema = z.object({ authorizeUrl: z.string().url() });

/** Query of /account/return, written by GET /auth/oauth/:provider/callback (302, no JSON body) */
export const oauthReturnQuerySchema = z.object({
  status: z.enum(oauthReturnStatuses),
  code: z.enum(oauthReturnCodes).optional(),
  linked: z.literal('1').optional(),
  returnTo: returnToSchema.optional(),
});

/** POST /auth/link/confirm; request emptyRequestSchema */
export const linkConfirmResponseSchema = identityResponseSchema;
/** POST /auth/link/decline; request emptyRequestSchema */
export const linkDeclineResponseSchema = sessionResponseSchema;

/** GET /auth/identities */
export const identitiesResponseSchema = listOf(identitySchema);
/** DELETE /auth/identities/:id */
export const deleteIdentityResponseSchema = okResponseSchema;

/** POST /auth/merge */
export const mergeRequestSchema = z.object({ confirm: z.literal(true) }).strict();
export const mergeResponseSchema = z.object({
  survivorUserId: idSchema,
  mergedUserId: idSchema,
  moved: z.object({
    identities: countSchema,
    submissions: countSchema,
    qqBindings: countSchema,
    gitClaims: countSchema,
  }),
  totalPoints: z.number().int(),
});

// ----- Sessions -----
/** POST /auth/logout */
export const logoutResponseSchema = okResponseSchema;
/** GET /auth/sessions */
export const sessionsResponseSchema = listOf(
  z.object({
    id: idSchema,
    current: z.boolean(),
    authMethod: z.enum(authMethods),
    device: z.string(),
    createdAt: timestampSchema,
    lastSeenAt: timestampSchema,
  }),
);
/** DELETE /auth/sessions/:id and POST /auth/sessions/revoke-others */
export const revokeSessionsResponseSchema = z.object({ revoked: countSchema });

// ----- Historical commits -----
export const gitClaimSchema = z.object({
  id: idSchema,
  authorName: z.string(),
  emailMasked: z.string(),
  evidence: z.enum(claimEvidences),
  status: z.enum(claimStatuses),
  commitCount: countSchema,
  createdAt: timestampSchema,
});
export type GitClaim = z.infer<typeof gitClaimSchema>;
/** GET /auth/git-claims */
export const gitClaimsResponseSchema = listOf(gitClaimSchema).extend({
  candidates: z.array(
    z.object({
      gitAuthorId: idSchema,
      authorName: z.string(),
      emailMasked: z.string(),
      commitCount: countSchema,
      evidence: z.enum(claimEvidences),
    }),
  ),
});
/** GET /auth/git-authors */
export const gitAuthorsQuerySchema = z.object({ q: z.string().trim().min(2).max(40) });
export const gitAuthorsResponseSchema = listOf(
  z.object({
    gitAuthorId: idSchema,
    authorName: z.string(),
    emailMasked: z.string(),
    commitCount: countSchema,
    isClaimed: z.boolean(),
  }),
);
/** POST /auth/git-claims */
export const createGitClaimRequestSchema = z
  .object({ gitAuthorId: uuidSchema, statement: noteText(10, 500).optional() })
  .strict();
export const createGitClaimResponseSchema = gitClaimSchema.extend({ awardedPoints: countSchema });
