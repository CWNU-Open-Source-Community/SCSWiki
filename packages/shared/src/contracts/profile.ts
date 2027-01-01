import { z } from 'zod';
import { pointReasons, submissionTypes } from '../enums';
import { gitAttributions, sessionUserSchema, userBadges } from './auth';
import {
  countSchema,
  idSchema,
  listOf,
  okResponseSchema,
  pageQuery,
  timestampSchema,
  uuidSchema,
} from './common';
import { semesterKeySchema } from './submissions';

export const ledgerKinds = ['award', 'legacy_award', 'reversal', 'adjustment'] as const;
export const contributorSources = ['submission', 'git_history'] as const;
export const notificationKinds = [
  'submission.approved',
  'submission.rejected',
  'submission.changes_requested',
  'points.adjusted',
  'git_claim.decided',
] as const;
export const botKinds = ['onebot', 'qq_official', 'custom'] as const;
export const externalIdKinds = ['qq_number', 'user_openid', 'member_openid'] as const;
export type ExternalIdKind = (typeof externalIdKinds)[number];

/** GET /users/:handle */
export const publicProfileResponseSchema = z.object({
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: z.string().url().nullable(),
  bio: z.string().nullable(),
  joinedAt: timestampSchema,
  totalPoints: z.number().int(),
  semesterPoints: z.number().int(),
  badges: z.array(z.enum(userBadges)),
  contributions: z.array(
    z.object({
      type: z.enum(submissionTypes),
      title: z.string(),
      pagePath: z.string(),
      points: z.number().int(),
      approvedAt: timestampSchema,
    }),
  ),
});
export type PublicProfile = z.infer<typeof publicProfileResponseSchema>;

// Nullable as in contribution_ledger: only awards have a reason, only submissions have a title.
export const ledgerEntrySchema = z.object({
  id: idSchema,
  kind: z.enum(ledgerKinds),
  points: z.number().int(),
  pointReason: z.enum(pointReasons).nullable(),
  semester: semesterKeySchema,
  submissionId: idSchema.nullable(),
  title: z.string().nullable(),
  mergedIntoLedgerId: idSchema.nullable(),
  note: z.string().nullable(),
  createdAt: timestampSchema,
});
export type LedgerEntry = z.infer<typeof ledgerEntrySchema>;
/** GET /me/contributions */
export const contributionsQuerySchema = z.object({
  semester: semesterKeySchema.optional(),
  ...pageQuery,
});
export const contributionsResponseSchema = listOf(ledgerEntrySchema).extend({
  totalPoints: z.number().int(),
  bySemester: z.array(z.object({ semester: semesterKeySchema, points: z.number().int() })),
});

/** PATCH /me/profile */
export const updateProfileRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(40).optional(),
    handle: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{2,29}$/)
      .optional(),
    bio: z.string().trim().max(200).nullable().optional(),
    isProfilePublic: z.boolean().optional(),
    isOnLeaderboard: z.boolean().optional(),
    qqGroupNotifyEnabled: z.boolean().optional(),
    gitAttribution: z.enum(gitAttributions).optional(),
  })
  .strict();
// The session user plus the editable fields that the session does not carry.
export const ownProfileSchema = sessionUserSchema.extend({
  bio: z.string().nullable(),
  isProfilePublic: z.boolean(),
  isOnLeaderboard: z.boolean(),
});
export const updateProfileResponseSchema = z.object({ user: ownProfileSchema });

/** DELETE /me */
export const deleteAccountRequestSchema = z.object({ confirm: z.literal('注销账号') }).strict();
export const deleteAccountResponseSchema = okResponseSchema;

/** GET /pages/contributors */
export const pageContributorsQuerySchema = z.object({
  path: z.string().max(200).regex(/^\//),
});
export const pageContributorsResponseSchema = z.object({
  path: z.string(),
  items: z.array(
    z.object({
      displayName: z.string(),
      handle: z.string().nullable(),
      avatarUrl: z.string().url().nullable(),
      source: z.enum(contributorSources),
      contributionCount: countSchema,
      lastContributedAt: timestampSchema,
    }),
  ),
});

/** GET /me/notifications */
export const notificationsQuerySchema = z.object({
  unread: z.enum(['true', 'false']).optional(),
  ...pageQuery,
});
export const notificationsResponseSchema = listOf(
  z.object({
    id: idSchema,
    kind: z.enum(notificationKinds),
    payload: z.record(z.unknown()),
    readAt: timestampSchema.nullable(),
    createdAt: timestampSchema,
  }),
).extend({ unreadCount: countSchema });
/** POST /me/notifications/read */
export const readNotificationsRequestSchema = z.union([
  z.object({ ids: z.array(uuidSchema).min(1).max(50) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export const readNotificationsResponseSchema = z.object({ updated: countSchema });

// 31 symbols without the look-alikes 0, 1, I, L and O; compared after NFKC and upper-casing.
export const bindCodeAlphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const bindCodeSchema = z.string().regex(/^[2-9A-HJKMNP-Z]{6}$/);
/** POST /me/qq/bind-code; request emptyRequestSchema */
export const createBindCodeResponseSchema = z.object({
  code: bindCodeSchema,
  command: z.string(),
  expiresAt: timestampSchema,
});
/** GET /me/qq/bindings */
export const qqBindingsResponseSchema = listOf(
  z.object({
    id: idSchema,
    botName: z.string(),
    platform: z.enum(botKinds),
    externalIdKind: z.enum(externalIdKinds).optional(),
    externalUserMasked: z.string(),
    boundAt: timestampSchema,
  }),
);
/** DELETE /me/qq/bindings/:id */
export const deleteQqBindingResponseSchema = okResponseSchema;
