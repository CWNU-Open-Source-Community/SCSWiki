import { z } from 'zod';
import { countSchema, listOf, pageQuery, timestampSchema } from './common';
import { semesterKeySchema } from './submissions';

export const leaderboardScopes = ['all', 'semester'] as const;

/** GET /leaderboard. `semester` defaults to the current one on the server. */
export const leaderboardQuerySchema = z.object({
  scope: z.enum(leaderboardScopes).default('semester'),
  semester: semesterKeySchema.optional(),
  ...pageQuery,
});
export const leaderboardEntrySchema = z.object({
  rank: z.number().int().min(1),
  user: z.object({
    handle: z.string(),
    displayName: z.string(),
    avatarUrl: z.string().url().nullable(),
  }),
  points: z.number().int(),
  approvedCount: countSchema,
});
export type LeaderboardEntry = z.infer<typeof leaderboardEntrySchema>;
export const leaderboardResponseSchema = listOf(leaderboardEntrySchema).extend({
  scope: z.enum(leaderboardScopes),
  semester: semesterKeySchema.nullable(), // null when scope is all
  generatedAt: timestampSchema,
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;
