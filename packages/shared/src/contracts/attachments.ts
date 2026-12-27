import { z } from 'zod';
import { attachmentStatuses } from '../enums';
import { countSchema, idSchema, okResponseSchema, timestampSchema, uuidSchema } from './common';
import { sha256Schema } from './submissions';

export const attachmentRejectCodes = [
  'type_mismatch',
  'hash_mismatch',
  'archive_encrypted',
  'archive_too_many_entries',
  'archive_too_large',
  'archive_ratio',
  'archive_path',
  'archive_forbidden_file',
  'archive_nested',
  'malware',
  'corrupt',
] as const;
export type AttachmentRejectCode = (typeof attachmentRejectCodes)[number];

export const attachmentSchema = z.object({
  id: idSchema,
  status: z.enum(attachmentStatuses),
  fileName: z.string(),
  sizeBytes: countSchema,
  rejectCode: z.enum(attachmentRejectCodes).nullable(),
  url: z.string().url().nullable(), // set only when public
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** POST /attachments. Type, size and quota have their own error codes and are checked by the route. */
export const createAttachmentRequestSchema = z
  .object({
    submissionId: uuidSchema,
    fileName: z.string().trim().min(1).max(200),
    sizeBytes: z.number().int().min(1),
    mime: z.string().min(1).max(200),
    sha256: sha256Schema,
  })
  .strict();
export const createAttachmentResponseSchema = z.object({
  attachment: attachmentSchema,
  upload: z.object({
    method: z.literal('PUT'),
    url: z.string().url(),
    headers: z.record(z.string()),
    expiresAt: timestampSchema,
  }),
});

/** POST /attachments/:id/complete (request emptyRequestSchema) and GET /attachments/:id */
export const attachmentResponseSchema = z.object({ attachment: attachmentSchema });
/** DELETE /attachments/:id */
export const deleteAttachmentResponseSchema = okResponseSchema;
/** GET /admin/attachments/:id/download */
export const attachmentDownloadResponseSchema = z.object({
  url: z.string().url(),
  expiresAt: timestampSchema,
});
