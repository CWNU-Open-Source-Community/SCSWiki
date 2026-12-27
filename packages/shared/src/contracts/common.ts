import { z } from 'zod';

// Conventions of B3.1 shared by all contract files.
// Response schemas never transform or fill in values, so their input and output types are equal and
// they fit `z.ZodType<T>` of the API client (F3.2). Unknown response keys are dropped, not rejected.
// Request bodies are strict. Where an endpoint has its own error code for a field (for example
// `invalid_semester` or `question_invalid`), the route maps the issue on that path to the code.

export const idSchema = z.string().min(1).max(64); // opaque to the client; requests use uuidSchema
export const uuidSchema = z.string().uuid();
export const timestampSchema = z.string().datetime(); // UTC, as Date.prototype.toISOString() writes it
export const countSchema = z.number().int().min(0);

export const okResponseSchema = z.object({ ok: z.literal(true) });
export const emptyRequestSchema = z.object({}).strict();

export function listOf<T extends z.ZodTypeAny>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}

// Query strings. Spread into the query schema of a list endpoint.
export const pageQuery = {
  cursor: z.string().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};

export const validationDetailsSchema = z.object({
  issues: z.array(z.object({ path: z.string(), message: z.string() })),
});
// `code` is a string on purpose: an answer with an unknown code must still be readable.
// The known values are `ApiErrorCode` in error-codes.ts.
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

// Reviewer and admin text fields. Same trimming as the payload schemas; never published.
export const noteText = (min: number, max: number) => z.string().trim().min(min).max(max);
