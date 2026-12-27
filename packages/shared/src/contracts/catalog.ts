import { z } from 'zod';
import { countSchema } from './common';
import { commitSchema, pagePathSchema, sha256Schema } from './submissions';

// Catalog and page source. Open to everybody; a token is only checked when it is sent.

/** GET /catalog/courses */
export const catalogCoursesResponseSchema = z.object({
  items: z.array(
    z.object({
      courseKey: z.string(),
      title: z.string(),
      path: z.string(), // '/materials/computer-os'
      categories: z.array(z.object({ title: z.string(), resources: z.array(z.string()) })), // resource titles
    }),
  ),
});

/** GET /catalog/search */
export const catalogKinds = ['page', 'material', 'event'] as const;
export const catalogSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(80), // keyword or a code such as #M-OS
  kind: z.enum(['all', ...catalogKinds]).default('all'),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
const place = {
  title: z.string(),
  path: z.string(),
  url: z.string().url(),
  code: z.string(),
  editable: z.boolean(),
};
export const catalogItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), ...place, summary: z.string() }),
  z.object({
    kind: z.literal('material'),
    ...place,
    courseKey: z.string(),
    course: z.string(),
    format: z.string(),
    sizeLabel: z.string(),
  }),
  z.object({
    kind: z.literal('event'),
    ...place,
    eventKind: z.string(),
    topic: z.string(),
    schedule: z.string(),
    needsReview: z.boolean(),
    officialUrl: z.string().nullable(),
  }),
]);
export const catalogSearchResponseSchema = z.object({
  items: z.array(catalogItemSchema),
  total: countSchema, // matches before the limit
  degraded: z.boolean(), // the full-text index is not loaded; pages come from the code registry only
});

/** GET /pages/source */
export const pageSourceQuerySchema = z.object({ path: pagePathSchema });
export const pageSourceResponseSchema = z.object({
  path: z.string(),
  title: z.string(),
  status: z.string().nullable(), // front matter: active, needs-review, draft, archived
  contentType: z.string().nullable(), // front matter: official-source, verified, experience, archived
  sources: z.array(z.object({ name: z.string(), url: z.string().nullable() })),
  baseCommit: commitSchema,
  baseSha256: sha256Schema, // whole file at baseCommit, front matter included
  body: z.string(), // the part a page_revision replaces
  pendingUpdate: z.boolean(), // an approved edit is live but not yet in Git
});
