import { z } from 'zod';
import {
  botOutputModes,
  gitSyncStatuses,
  pointReasons,
  submissionChannels,
  submissionStatuses,
  submissionTypes,
  userRoles,
} from '../enums';
import { attachmentSchema } from './attachments';
import { gitClaimSchema } from './auth';
import { botScopes } from './bot-endpoints';
import {
  countSchema,
  idSchema,
  listOf,
  noteText,
  okResponseSchema,
  pageQuery,
  timestampSchema,
  uuidSchema,
} from './common';
import { botKinds, ledgerEntrySchema } from './profile';
import { reviewActions, submissionSchema } from './submission-endpoints';
import { commitSchema, semesterKeySchema, sha256Schema } from './submissions';

// Field lists without a JSON example take their nullability from the columns of B2.1.

export const userStatuses = ['active', 'suspended', 'merged', 'deleted'] as const;
export const warningCodes = [
  'phone_number',
  'id_number',
  'student_number',
  'qq_group',
  'privacy_boundary',
  'av_not_configured',
  'av_suspicious',
  'av_degraded',
] as const;
export const jobTopics = [
  'attachment.scan',
  'attachment.promote',
  'attachment.delete_object',
  'knowledge.embed',
  'knowledge.reindex',
  'bot.fanout',
  'git_authors.refresh',
  'submission.ai_prereview',
  'bot.submission_status',
  'bot.review_alert',
] as const;
export const jobStatuses = ['pending', 'processing', 'done', 'failed_retryable', 'dead'] as const;
export const actorTypes = ['user', 'bot', 'system', 'cli'] as const;
export const botClientStatuses = ['active', 'disabled'] as const;
export const botGroupStatuses = ['active', 'muted', 'blocked'] as const;
export const serviceStates = ['ok', 'unavailable', 'not_configured'] as const;

const personSchema = z.object({ handle: z.string(), displayName: z.string() });
const reasonSchema = noteText(4, 500);
const againstSha256 = sha256Schema;
const resolvedBody = z.string().min(1).max(100_000);
const resolvedQuote = z.string().min(1).max(500);
const resolvedReplacement = z.string().max(500);

// ----- Review -----
export const claimSchema = z.object({
  reviewer: z.string(),
  expiresAt: timestampSchema,
  isMine: z.boolean(),
});
export type ReviewClaim = z.infer<typeof claimSchema>;

export const queueStates = ['available', 'mine', 'all', 'changes_requested', 'resolved'] as const;
export type QueueState = (typeof queueStates)[number];

/** GET /admin/queue and GET /admin/submissions */
export const queueQuerySchema = z.object({
  state: z.enum(queueStates).default('available'),
  status: z.enum(submissionStatuses).optional(),
  type: z.enum(submissionTypes).optional(),
  ...pageQuery,
});
export const queueItemSchema = z.object({
  id: idSchema,
  type: z.enum(submissionTypes),
  title: z.string(),
  status: z.enum(submissionStatuses),
  author: personSchema,
  submittedAt: timestampSchema,
  claim: claimSchema.nullable(),
  canClaim: z.boolean(),
  attachmentCount: countSchema,
  submittedVia: z.enum(submissionChannels).optional(), // absent means web: the API may be older
  currentRevisionNo: countSchema.optional(),
  awardedPoints: countSchema.nullable().optional(),
  decidedAt: timestampSchema.nullable().optional(),
  updatedAt: timestampSchema.optional(),
});
export type QueueItem = z.infer<typeof queueItemSchema>;
export const queueSummaryCountsSchema = z.object({
  available: countSchema,
  mine: countSchema,
  pendingTotal: countSchema,
  changesRequested: countSchema,
  resolved: countSchema,
});
export type QueueSummaryCounts = z.infer<typeof queueSummaryCountsSchema>;
export const queueResponseSchema = listOf(queueItemSchema).extend({
  counts: queueSummaryCountsSchema.optional(),
});

export const avScanStatuses = [
  'clean',
  'suspicious',
  'scan_timeout',
  'scan_error',
  'rate_limited',
  'not_configured',
] as const;
export type AvScanStatus = (typeof avScanStatuses)[number];

export const avScanEngines = ['virustotal', 'clamav', 'none'] as const;
export type AvScanEngine = (typeof avScanEngines)[number];

export const attachmentScanSchema = z.object({
  detectedMime: z.string().nullable(),
  sha256Verified: z.boolean(),
  av: z.enum(avScanStatuses),
  entries: countSchema.nullable(), // null when the file is not an archive
  inflatedBytes: countSchema.nullable(),
  engine: z.enum(avScanEngines).optional(),
  summary: z.string().optional(),
  malicious: countSchema.optional(),
  suspicious: countSchema.optional(),
  harmless: countSchema.optional(),
  undetected: countSchema.optional(),
  totalEngines: countSchema.optional(),
  analysisId: z.string().optional(),
  reportUrl: z.string().url().optional(),
  error: z.string().optional(),
  scannedAt: timestampSchema.optional(),
});
export type AttachmentScanMeta = z.infer<typeof attachmentScanSchema>;
export const adminAttachmentSchema = attachmentSchema.extend({
  scan: attachmentScanSchema.nullable(), // null before the scan has finished
});
/** POST /admin/attachments/:id/rescan; request emptyRequestSchema */
export const adminAttachmentRescanResponseSchema = z.object({
  attachment: adminAttachmentSchema,
});

export const aiPrereviewStatuses = [
  'disabled',
  'not_run',
  'pending',
  'running',
  'completed',
  'failed',
] as const;
export type AiPrereviewStatus = (typeof aiPrereviewStatuses)[number];

export const aiPrereviewRiskLevels = ['low', 'medium', 'high'] as const;
export type AiPrereviewRiskLevel = (typeof aiPrereviewRiskLevels)[number];

export const aiPrereviewFindingSeverities = ['high', 'medium', 'low'] as const;
export type AiPrereviewFindingSeverity = (typeof aiPrereviewFindingSeverities)[number];

export const aiPrereviewFindingCategories = [
  'privacy',
  'copyright_portrait',
  'compliance',
  'broken_link',
  'factual_accuracy',
  'packaging',
  'other',
] as const;
export type AiPrereviewFindingCategory = (typeof aiPrereviewFindingCategories)[number];

export const aiPrereviewFindingSchema = z.object({
  severity: z.enum(aiPrereviewFindingSeverities),
  category: z.enum(aiPrereviewFindingCategories),
  location: z.string(),
  detail: z.string(),
  suggestion: z.string(),
});
export type AiPrereviewFinding = z.infer<typeof aiPrereviewFindingSchema>;

export const aiPrereviewReportSchema = z.object({
  riskLevel: z.enum(aiPrereviewRiskLevels),
  summary: z.string(),
  findings: z.array(aiPrereviewFindingSchema),
});
export type AiPrereviewReport = z.infer<typeof aiPrereviewReportSchema>;

export const aiPrereviewStaticChecksSchema = z.object({
  archiveEntries: countSchema,
  htmlPages: countSchema,
  markdownFiles: countSchema,
  declaredPageCounts: z.array(countSchema),
  pageCountMismatch: z.string().nullable(),
  brokenRelativeLinks: z.array(
    z.object({
      sourceFile: z.string(),
      target: z.string(),
    }),
  ),
  externalDomains: z.array(
    z.object({
      domain: z.string(),
      count: countSchema,
    }),
  ),
  nonReservedEmails: z.array(
    z.object({
      location: z.string(),
      maskedEmail: z.string(),
      domain: z.string(),
    }),
  ),
  sensitivePatterns: z.array(
    z.object({
      kind: z.string(),
      location: z.string(),
      snippet: z.string(),
    }),
  ),
  imageCount: countSchema,
  exifImageCount: countSchema,
  gpsImageCount: countSchema,
  exifImages: z.array(
    z.object({
      location: z.string(),
      hasGps: z.boolean(),
      tags: z.array(z.string()),
    }),
  ),
  sampledImages: countSchema,
  promptInjectionSuspected: z.boolean(),
});
export type AiPrereviewStaticChecks = z.infer<typeof aiPrereviewStaticChecksSchema>;

export const aiPrereviewStateSchema = z.object({
  enabled: z.boolean(),
  status: z.enum(aiPrereviewStatuses),
  revisionNo: countSchema,
  model: z.string().nullable(),
  report: aiPrereviewReportSchema.nullable(),
  staticChecks: aiPrereviewStaticChecksSchema.nullable(),
  error: z.string().nullable(),
  generatedAt: timestampSchema.nullable(),
  updatedAt: timestampSchema.nullable(),
});
export type AiPrereviewState = z.infer<typeof aiPrereviewStateSchema>;

/** POST /admin/submissions/:id/ai-prereview; request emptyRequestSchema */
export const adminAiPrereviewTriggerResponseSchema = z.object({
  aiPrereview: aiPrereviewStateSchema,
});
export const pointOptionSchema = z.object({
  reason: z.enum(pointReasons),
  min: countSchema,
  max: countSchema,
  default: countSchema,
  mergedIntoLedgerId: idSchema.nullable(),
});
export const reviewDiffSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('markdown'),
    before: z.string(),
    after: z.string(),
    current: z.string(),
    currentSha256: sha256Schema,
  }),
  z.object({
    kind: z.literal('quote'),
    before: z.string(),
    after: z.string(),
    matchCount: countSchema,
  }),
  z.object({ kind: z.literal('none') }),
]);
/** Text supplied by the reviewer. The server also stores the page body it was compared with. */
export const resolutionSchema = z.union([
  z.object({ resolvedBody: z.string(), againstSha256 }),
  z.object({ resolvedQuote: z.string(), resolvedReplacement: z.string() }),
]);
export const reviewHistoryEntrySchema = z.object({
  action: z.enum(reviewActions),
  revisionNo: countSchema,
  reviewer: z.string(),
  noteToAuthor: z.string().nullable(),
  internalNote: z.string().nullable().optional(),
  createdAt: timestampSchema,
});

export const authorOpenChangesItemSchema = z.object({
  id: idSchema,
  type: z.enum(submissionTypes),
  title: z.string(),
  currentRevisionNo: countSchema,
  updatedAt: timestampSchema,
});
export type AuthorOpenChangesItem = z.infer<typeof authorOpenChangesItemSchema>;

/** GET /admin/submissions/:id */
export const adminSubmissionResponseSchema = z.object({
  submission: submissionSchema.extend({ attachments: z.array(adminAttachmentSchema) }),
  author: personSchema.extend({ totalPoints: z.number().int(), approvedCount: countSchema }),
  warnings: z.array(
    z.object({ code: z.enum(warningCodes), path: z.string(), message: z.string() }),
  ),
  resolution: resolutionSchema.nullable(),
  claim: claimSchema.nullable(),
  diff: reviewDiffSchema,
  previousRevision: z
    .object({ revisionNo: countSchema, payload: z.record(z.unknown()) })
    .nullable(), // null for the first revision
  points: z.array(pointOptionSchema),
  publicNames: z.record(z.string()),
  history: z.array(reviewHistoryEntrySchema),
  aiPrereview: aiPrereviewStateSchema.optional(),
  authorOpenChangesRequested: z.array(authorOpenChangesItemSchema).optional(),
});
export type AdminSubmissionDetail = z.infer<typeof adminSubmissionResponseSchema>;

/** POST /admin/submissions/:id/claim; request emptyRequestSchema */
export const claimResponseSchema = z.object({ claim: claimSchema });
/** POST /admin/submissions/:id/release; request emptyRequestSchema */
export const releaseResponseSchema = okResponseSchema;

export const publicNameSchema = z
  .string()
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** POST /admin/submissions/:id/approve */
export const approveRequestSchema = z
  .object({
    revisionNo: z.number().int().min(1),
    points: z.number().int().min(0).max(100),
    pointReason: z.enum(pointReasons),
    noteToAuthor: noteText(1, 1000).optional(),
    internalNote: noteText(1, 2000).optional(),
    gitSync: z.boolean().optional(), // absent = true; false only for a quick_fix already fixed
    publicNames: z.record(uuidSchema, publicNameSchema).optional(),
    resolvedBody: resolvedBody.optional(),
    againstSha256: againstSha256.optional(),
    resolvedQuote: resolvedQuote.optional(),
    resolvedReplacement: resolvedReplacement.optional(),
  })
  .strict()
  .refine((value) => (value.resolvedBody === undefined) === (value.againstSha256 === undefined), {
    path: ['againstSha256'],
    message: '合并后的正文需要同时提交所依据版本的哈希',
  })
  .refine(
    (value) => (value.resolvedQuote === undefined) === (value.resolvedReplacement === undefined),
    { path: ['resolvedReplacement'], message: '原文和改后内容需要同时填写' },
  );
export type ApproveInput = z.infer<typeof approveRequestSchema>;
// A decision only promises what the approve example shows; a full Submission satisfies it as well.
export const decidedSubmissionSchema = submissionSchema.pick({
  id: true,
  status: true,
  awardedPoints: true,
  gitSyncStatus: true,
});
export const approveResponseSchema = z.object({
  submission: decidedSubmissionSchema,
  ledgerEntryId: idSchema,
  mergedIntoLedgerId: idSchema.nullable(),
  semester: semesterKeySchema,
  knowledge: z.object({ patchId: idSchema.nullable(), live: z.boolean() }),
});

/** POST /admin/submissions/:id/reject and .../request-changes */
export const reviewNoteRequestSchema = z
  .object({
    revisionNo: z.number().int().min(1),
    noteToAuthor: noteText(2, 1000),
    internalNote: noteText(1, 2000).optional(),
  })
  .strict();
export type ReviewNoteInput = z.infer<typeof reviewNoteRequestSchema>;
export const reviewDecisionResponseSchema = z.object({ submission: decidedSubmissionSchema });

/** POST /admin/submissions/:id/supersede */
export const supersedeSubmissionRequestSchema = z
  .object({
    supersededBySubmissionId: uuidSchema.optional(),
    noteToAuthor: noteText(2, 1000).optional(),
    internalNote: noteText(1, 2000).optional(),
  })
  .strict();
export type SupersedeSubmissionInput = z.infer<typeof supersedeSubmissionRequestSchema>;
export const supersedeSubmissionResponseSchema = reviewDecisionResponseSchema;

/** POST /admin/submissions/:id/comments */
export const reviewCommentRequestSchema = z
  .object({ revisionNo: z.number().int().min(1), internalNote: noteText(1, 2000) })
  .strict();
export const reviewCommentResponseSchema = z.object({
  review: reviewHistoryEntrySchema.extend({ internalNote: z.string() }),
});

/** POST /admin/submissions/:id/removal-published */
export const removalPublishedRequestSchema = z.object({ commit: commitSchema }).strict();
export const removalPublishedResponseSchema = okResponseSchema.extend({ visible: z.boolean() });

/** POST /admin/submissions/:id/takedown */
export const takedownRequestSchema = z
  .object({ reason: reasonSchema, reverseAward: z.boolean() })
  .strict();
export const takedownResponseSchema = okResponseSchema.extend({
  reversalId: idSchema.nullable(), // null when the award was not reversed
  needsManualRemoval: z.boolean(),
});

// ----- Git sync and jobs -----
/** GET /admin/git-sync */
export const gitSyncQuerySchema = z.object({
  status: z.enum(gitSyncStatuses).optional(),
  ...pageQuery,
});
export const gitSyncJobSchema = z.object({
  id: idSchema,
  submissionId: idSchema,
  title: z.string(),
  status: z.enum(gitSyncStatuses),
  batchId: idSchema.nullable(),
  branch: z.string().nullable(),
  prNumber: z.number().int().nullable(),
  prUrl: z.string().url().nullable(),
  attempts: countSchema,
  nextAttemptAt: timestampSchema,
  lastErrorCode: z.string().nullable(),
  lastErrorMessage: z.string().nullable(),
  updatedAt: timestampSchema,
});
export type GitSyncJob = z.infer<typeof gitSyncJobSchema>;
export const gitSyncConfigSummarySchema = z.object({
  enabled: z.boolean(),
  autoMerge: z.boolean(),
  minIntervalSeconds: countSchema,
});
export type GitSyncConfigSummary = z.infer<typeof gitSyncConfigSummarySchema>;

export const gitSyncListResponseSchema = listOf(gitSyncJobSchema).extend({
  gitSync: gitSyncConfigSummarySchema.optional(),
});
/** GET /admin/git-sync/:id */
export const gitSyncDetailResponseSchema = z.object({
  job: gitSyncJobSchema,
  conflict: z
    .object({
      currentBody: z.string(),
      currentSha256: sha256Schema,
      proposedBody: z.string(),
    })
    .nullable(),
});
/** POST /admin/git-sync/:id/resolve */
export const gitSyncResolveRequestSchema = z.union([
  z.object({ resolvedBody, againstSha256 }).strict(),
  z.object({ resolvedQuote, resolvedReplacement }).strict(),
]);
/** POST /admin/git-sync/:id/retry (request emptyRequestSchema) and .../resolve */
export const gitSyncJobResponseSchema = z.object({ job: gitSyncJobSchema });
/** POST /admin/git-sync/run; request emptyRequestSchema */
export const gitSyncRunResponseSchema = okResponseSchema;

/** GET /admin/jobs */
export const jobsQuerySchema = z.object({
  status: z.enum(jobStatuses).optional(),
  topic: z.enum(jobTopics).optional(),
  ...pageQuery,
});
export const outboxJobSchema = z.object({
  id: idSchema,
  topic: z.enum(jobTopics),
  status: z.enum(jobStatuses),
  attempts: countSchema,
  lastError: z.string().nullable(),
  createdAt: timestampSchema,
});
export const jobsResponseSchema = listOf(outboxJobSchema);
/** POST /admin/jobs/:id/retry; request emptyRequestSchema */
export const jobResponseSchema = z.object({ job: outboxJobSchema });

// ----- Ledger -----
/** GET /admin/ledger */
export const ledgerQuerySchema = z.object({
  userId: uuidSchema.optional(),
  semester: semesterKeySchema.optional(),
  ...pageQuery,
});
export const adminLedgerEntrySchema = ledgerEntrySchema.extend({ userId: idSchema });
export const ledgerResponseSchema = listOf(adminLedgerEntrySchema);
/** POST /admin/ledger/adjustments */
export const ledgerAdjustmentRequestSchema = z
  .object({
    userId: uuidSchema,
    points: z
      .number()
      .int()
      .min(-200)
      .max(200)
      .refine((value) => value !== 0, '调整分值不能为 0'),
    note: reasonSchema,
    semester: semesterKeySchema.optional(),
  })
  .strict();
/** POST /admin/ledger/:id/reversal */
export const ledgerReversalRequestSchema = z.object({ note: reasonSchema }).strict();
export const ledgerEntryResponseSchema = z.object({ entry: adminLedgerEntrySchema });

// ----- Users and claims -----
/** GET /admin/users */
export const usersQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  role: z.enum(userRoles).optional(),
  ...pageQuery,
});
export const adminUserSchema = personSchema.extend({
  id: idSchema,
  role: z.enum(userRoles),
  status: z.enum(userStatuses),
  totalPoints: z.number().int(),
  createdAt: timestampSchema,
});
export const usersResponseSchema = listOf(adminUserSchema);
/** PATCH /admin/users/:id/role */
export const updateUserRoleRequestSchema = z
  .object({ role: z.enum(userRoles), reason: reasonSchema })
  .strict();
/** PATCH /admin/users/:id/status */
export const updateUserStatusRequestSchema = z
  .object({ status: z.enum(['active', 'suspended']), reason: reasonSchema })
  .strict();
export const adminUserResponseSchema = z.object({ user: adminUserSchema });

/** GET /admin/git-claims */
export const adminGitClaimsQuerySchema = z.object({
  status: gitClaimSchema.shape.status.optional(),
  ...pageQuery,
});
export const adminGitClaimItemSchema = gitClaimSchema.extend({
  user: personSchema.extend({ id: idSchema }),
  statement: z.string().nullable(),
  decidedAt: timestampSchema.nullable(),
  decisionNote: z.string().nullable(),
  commitsBySemester: z.record(countSchema),
  awardedPoints: countSchema,
  estimatedPoints: countSchema, // additional points if verified now, zero after a decision
});
export type AdminGitClaimItem = z.infer<typeof adminGitClaimItemSchema>;
export const adminGitClaimsListResponseSchema = listOf(adminGitClaimItemSchema);
/** POST /admin/git-claims/:id/decision */
export const adminGitClaimDecisionRequestSchema = z
  .object({
    decision: z.enum(['verified', 'rejected']),
    note: noteText(1, 500).optional(),
    expectedPoints: countSchema.max(200).optional(), // on approval, reject a stale preview
  })
  .strict();
export const adminGitClaimDecisionResponseSchema = z.object({
  claim: gitClaimSchema,
  awardedPoints: countSchema,
});
// Keep the original names for existing clients.
export const adminGitClaimSchema = adminGitClaimItemSchema;
export const adminGitClaimsResponseSchema = adminGitClaimsListResponseSchema;
export const gitClaimDecisionRequestSchema = adminGitClaimDecisionRequestSchema;
export const gitClaimDecisionResponseSchema = adminGitClaimDecisionResponseSchema;

// ----- Audit and system -----
/** GET /admin/audit */
export const auditQuerySchema = z.object({
  entityType: z.string().max(100).optional(),
  entityId: z.string().max(200).optional(),
  actorUserId: uuidSchema.optional(),
  action: z.string().max(100).optional(),
  ...pageQuery,
});
export const auditEntrySchema = z.object({
  id: z.number().int(), // bigint identity, the only numeric id
  occurredAt: timestampSchema,
  actor: z.object({
    type: z.enum(actorTypes),
    id: idSchema.nullable(), // user or bot client; null for system and cli
    label: z.string().nullable(),
  }),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  before: z.record(z.unknown()).nullable(),
  after: z.record(z.unknown()).nullable(),
  requestId: z.string().nullable(),
});
export const auditResponseSchema = listOf(auditEntrySchema);

/** GET /admin/system */
export const systemResponseSchema = z.object({
  redis: z.enum(serviceStates),
  storage: z.enum(serviceStates),
  worker: z.object({ lastHeartbeatAt: timestampSchema.nullable() }),
  overlay: z.object({ activePatches: countSchema, pendingEmbeddings: countSchema }),
  index: z.object({ gitCommit: z.string().nullable(), chunks: countSchema }),
  outbox: z.object({ due: countSchema, dead: countSchema }),
  gitSync: gitSyncConfigSummarySchema.optional(),
});

// ----- Bot clients -----
export const botClientSchema = z.object({
  id: idSchema,
  keyId: z.string(),
  name: z.string(),
  kind: z.enum(botKinds),
  status: z.enum(botClientStatuses),
  outputMode: z.enum(botOutputModes),
  scopes: z.array(z.enum(botScopes)),
  previousSecretExpiresAt: timestampSchema.nullable(),
  ipAllowlist: z.array(z.string()),
  webhookUrl: z.string().url().nullable(),
  qqAppId: z.string().nullable(),
  lastUsedAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
});
export type BotClient = z.infer<typeof botClientSchema>;
/** GET /admin/bot-clients */
export const botClientsResponseSchema = listOf(botClientSchema);

const botClientFields = {
  name: noteText(1, 80),
  outputMode: z.enum(botOutputModes),
  scopes: z.array(z.enum(botScopes)).min(1).max(botScopes.length),
  ipAllowlist: z.array(z.string().trim().min(1).max(64)).max(50).optional(), // CIDRs
  // Scheme and address rules answer 400 webhook_url_not_allowed and are checked by the route.
  webhookUrl: z.string().url().max(500).optional(),
  qqAppId: z.string().trim().min(1).max(64).optional(),
  qqAppSecret: z.string().min(1).max(256).optional(),
};
/** POST /admin/bot-clients */
export const createBotClientRequestSchema = z
  .object({ ...botClientFields, kind: z.enum(botKinds) })
  .strict()
  .refine((value) => value.kind !== 'qq_official' || value.outputMode === 'qq_official_safe', {
    path: ['outputMode'],
    message: 'QQ 官方机器人只能使用安全输出模式',
  })
  .refine((value) => value.kind !== 'qq_official' || value.qqAppId !== undefined, {
    path: ['qqAppId'],
    message: 'QQ 官方机器人需要填写 AppID',
  });
export const createBotClientResponseSchema = z.object({
  client: botClientSchema,
  secret: z.string(),
  webhookSecret: z.string().optional(),
});
/** PATCH /admin/bot-clients/:id */
export const updateBotClientRequestSchema = z
  .object({ ...botClientFields, status: z.enum(botClientStatuses) })
  .partial()
  .strict();
export const botClientResponseSchema = z.object({ client: botClientSchema });
/** POST /admin/bot-clients/:id/rotate-secret */
export const rotateBotSecretRequestSchema = z
  .object({ graceSeconds: z.number().int().min(0).max(604_800).default(86_400) })
  .strict();
export const rotateBotSecretResponseSchema = z.object({
  client: botClientSchema,
  secret: z.string(),
  previousSecretExpiresAt: timestampSchema.nullable(), // null when graceSeconds is 0
});

export const botGroupSchema = z.object({
  id: idSchema,
  externalGroupId: z.string(),
  displayName: z.string().nullable(),
  status: z.enum(botGroupStatuses),
  askPerMinute: countSchema,
  askPerDay: countSchema,
  proactiveEnabled: z.boolean(),
  submissionNotifyEnabled: z.boolean().optional(),
  reviewNotifyEnabled: z.boolean().optional(),
  lastSeenAt: timestampSchema,
  createdAt: timestampSchema,
});
export type BotGroup = z.infer<typeof botGroupSchema>;
/** GET /admin/bot-clients/:id/groups */
export const botGroupsQuerySchema = z.object(pageQuery);
export const botGroupsResponseSchema = listOf(botGroupSchema);
/** PATCH /admin/bot-groups/:id */
export const updateBotGroupRequestSchema = z
  .object({
    status: z.enum(botGroupStatuses).optional(),
    askPerMinute: z.number().int().min(0).max(60).optional(),
    askPerDay: z.number().int().min(0).max(5000).optional(),
    proactiveEnabled: z.boolean().optional(),
    submissionNotifyEnabled: z.boolean().optional(),
    reviewNotifyEnabled: z.boolean().optional(),
  })
  .strict();
export const botGroupResponseSchema = z.object({ group: botGroupSchema });

// Reviewers see only the masked group identifier and can change no client or quota settings.
export const botPushGroupSchema = botGroupSchema
  .omit({ externalGroupId: true, askPerDay: true, askPerMinute: true, reviewNotifyEnabled: true })
  .extend({ externalGroupIdMasked: z.string() });
export const botPushGroupsResponseSchema = listOf(botPushGroupSchema);
export const botPushGroupResponseSchema = z.object({ group: botPushGroupSchema });
const singleLine = (max: number) => noteText(1, max).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
export const updateBotPushGroupSchema = z
  .object({
    proactiveEnabled: z.boolean().optional(),
    submissionNotifyEnabled: z.boolean().optional(),
    displayName: singleLine(80).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.proactiveEnabled !== undefined ||
      v.submissionNotifyEnabled !== undefined ||
      v.displayName !== undefined,
  );
const broadcastTarget = {
  idempotencyKey: z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/),
  groupIds: z.array(uuidSchema).min(1).max(500).optional(),
};
export const botBroadcastRequestSchema = z.union([
  z
    .object({
      ...broadcastTarget,
      idempotencyKey: broadcastTarget.idempotencyKey.default('mobile_app_v1'),
      preset: z.literal('mobile_app_v1'),
    })
    .strict(),
  z
    .object({
      ...broadcastTarget,
      title: singleLine(48),
      items: z.array(singleLine(100)).min(1).max(6),
      footerNote: singleLine(100).optional(),
    })
    .strict(),
]);
export type BotBroadcastInput = z.infer<typeof botBroadcastRequestSchema>;
export const botBroadcastResponseSchema = z.object({
  sent: countSchema,
  failed: countSchema,
  skipped: countSchema,
});
