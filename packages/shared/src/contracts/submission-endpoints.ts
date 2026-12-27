import { z } from 'zod';
import { gitSyncStatuses, submissionChannels, submissionStatuses, submissionTypes } from '../enums';
import { attachmentSchema } from './attachments';
import { countSchema, idSchema, listOf, pageQuery, timestampSchema } from './common';
import { draftPayloadSchema } from './submissions';

// Responses of the /submissions endpoints. Their requests are the schemas in submissions.ts.

export const creditModes = ['public', 'anonymous'] as const;
export const baseStates = ['current', 'mergeable', 'conflict'] as const;
export const reviewActions = [
  'claim',
  'release',
  'approve',
  'reject',
  'request_changes',
  'comment',
] as const;

/** `Submission` of B3.3. The payload may be an incomplete draft, so only its `type` is guaranteed. */
export const submissionSchema = z.object({
  id: idSchema,
  type: z.enum(submissionTypes),
  status: z.enum(submissionStatuses),
  title: z.string(),
  creditMode: z.enum(creditModes),
  targetKey: z.string().nullable(),
  pagePath: z.string().nullable(),
  payload: draftPayloadSchema,
  currentRevisionNo: countSchema,
  lockVersion: z.number().int().min(1),
  attachments: z.array(attachmentSchema),
  awardedPoints: countSchema.nullable(),
  gitSyncStatus: z.enum(gitSyncStatuses),
  baseState: z.enum(baseStates).nullable(),
  latestReview: z
    .object({
      action: z.enum(reviewActions),
      noteToAuthor: z.string().nullable(),
      createdAt: timestampSchema,
    })
    .nullable(),
  submittedAt: timestampSchema.nullable(),
  decidedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  submittedVia: z.enum(submissionChannels).optional(), // absent means web: the API may be older
});
/** POST /submissions, GET and PATCH /submissions/:id, POST .../submit and .../withdraw */
export const submissionResponseSchema = submissionSchema;
export type SubmissionDetail = z.infer<typeof submissionSchema>;

/** GET /submissions */
export const submissionsQuerySchema = z.object({
  status: z.enum(submissionStatuses).optional(),
  type: z.enum(submissionTypes).optional(),
  ...pageQuery,
});
export const submissionListItemSchema = submissionSchema.omit({ payload: true });
export type SubmissionListItem = z.infer<typeof submissionListItemSchema>;
export const submissionsResponseSchema = listOf(submissionListItemSchema);
