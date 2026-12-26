import { z } from 'zod';

const text = (min: number, max: number) => z.string().trim().min(min).max(max); // reviewer only
// Every published single-line field. The characters are the ones that can start markup in Markdown or Vue.
const line = (min: number, max: number) =>
  text(min, max).refine(
    (value) =>
      !/[\u0000-\u001f\u007f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069<>{}`]/.test(value),
    '不能包含换行、尖括号、花括号或反引号',
  );
const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .min(2)
  .max(48);
// Site path as the reader sees it: '/start/faq', or '/start/' for an index page. No dot, '..', hash or .html.
export const pagePathSchema = z
  .string()
  .max(200)
  .regex(/^\/(?:[a-z0-9][a-z0-9-]*\/)+(?:[a-z0-9][a-z0-9-]*)?$/);
export const httpsUrlSchema = z
  .string()
  .max(500)
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      url.protocol === 'https:' && !url.username && !url.password && !url.hostname.startsWith('[')
    );
  }, '仅支持 https 链接')
  // Stored in canonical form, with every character encoded that could end a Markdown link.
  .transform((value) =>
    new URL(value).href.replace(
      /[()<>[\]{}`|'"\\^\s]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
    ),
  );
export const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
export const commitSchema = z.string().regex(/^[0-9a-f]{40}$/);
export const semesterKeySchema = z.string().regex(/^20\d{2}-(?:Spring|Fall)$/);
const instant = z.string().datetime({ offset: true });
const note = z.string().trim().max(500).optional(); // for the reviewer; never published
// Shape only. Both checks of F4.6 run on every Markdown field at submit and before commit.
const markdown = (min: number, max: number) => z.string().trim().min(min).max(max);
export const sourceSchema = z.object({ name: line(1, 80), url: httpsUrlSchema }).strict();

export const courseMaterialPayloadSchema = z
  .object({
    type: z.literal('course_material'),
    courseKey: slug.or(z.literal('c')), // must exist in courseMaterials
    category: line(2, 20), // must equal an existing categories[].title of that course
    title: line(2, 60),
    description: line(5, 200),
    semester: semesterKeySchema.optional(), // semester the material belongs to
    files: z
      .array(
        z
          .object({
            attachmentId: z.string().uuid(),
            title: line(2, 60),
            role: line(1, 20).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(5),
    rights: z
      .object({
        basis: z.enum(['author', 'group', 'public_source']),
        statement: text(5, 300), // authorization source note, reviewer only
        sourceName: line(2, 80).optional(),
        sourceUrl: httpsUrlSchema.optional(),
      })
      .strict(),
    note,
  })
  .strict()
  .refine(
    ({ rights }) =>
      rights.basis !== 'public_source' || Boolean(rights.sourceName && rights.sourceUrl),
    { path: ['rights', 'sourceUrl'], message: '公开来源资料需要填写来源名称和链接' },
  );

export const eventTopics = [
  '程序设计',
  '软件开发',
  '综合计算机',
  '人工智能与数据',
  '网络安全',
  '系统开发',
  '数学建模',
  '机器人与硬件',
  '创新创业',
  '开源实践',
] as const;

// Date order and "open requires close" are checked by eventSchema (event-schema.ts:55-81) on the
// server and in the form, so the rule exists once.
export const eventEntryPayloadSchema = z
  .object({
    type: z.literal('event_entry'),
    title: line(4, 60),
    slug,
    organizer: line(2, 60), // rendered as the first line of the body: 主办方：…
    description: line(10, 80),
    event: z
      .object({
        kind: z.enum(['开源活动', '学科竞赛', '社区共建']), // equals eventKinds in events.ts:3
        scope: z.enum(['series', 'edition']),
        aliases: z.array(line(1, 40)).min(1).max(6),
        topic: z.enum(eventTopics),
        eyebrow: line(1, 20),
        tags: z.array(line(1, 12)).min(1).max(4),
        beginner: z.boolean(),
        schedule: line(2, 40),
        registrationOpen: instant.optional(),
        registrationClose: instant.optional(),
        start: instant.optional(),
        end: instant.optional(),
        officialUrl: httpsUrlSchema.optional(),
        overview: z
          .object({
            format: line(2, 40),
            focus: line(2, 40),
            preparation: line(2, 40),
            deliverable: line(2, 40),
          })
          .strict(),
        artworkSymbol: z.enum(['code', 'data', 'project', 'book']),
      })
      .strict(),
    body: markdown(80, 6_000),
    references: z.array(line(2, 80)).min(1).max(10), // names only, no URL
    sourceUrls: z.array(httpsUrlSchema).min(1).max(5), // reviewer only
    note,
  })
  .strict();

export const pageRevisionPayloadSchema = z
  .object({
    type: z.literal('page_revision'),
    pagePath: pagePathSchema,
    anchor: line(1, 120).optional(),
    baseCommit: commitSchema,
    baseSha256: sha256Schema, // whole file, front matter included (F4.7)
    proposedBody: markdown(20, 100_000), // body without front matter
    summary: line(5, 80),
    reason: text(5, 500),
    sourceUrls: z.array(httpsUrlSchema).max(5).default([]),
    note,
  })
  .strict();

const faqFields = {
  type: z.literal('faq_guide'),
  sourceType: z.enum(['official', 'experience']),
  sources: z.array(sourceSchema).max(8).default([]),
  note,
};
export const faqPayloadSchema = z
  .object({
    ...faqFields,
    kind: z.literal('faq'),
    target: z.enum(['/start/faq', '/faq/community']),
    question: line(4, 40),
    answer: markdown(10, 3_000),
  })
  .strict();
export const guidePayloadSchema = z
  .object({
    ...faqFields,
    kind: z.literal('guide'),
    section: z.enum(['study', 'development', 'competitions', 'career', 'campus', 'research']),
    slug,
    title: line(4, 40),
    description: line(10, 80),
    audience: z.array(line(1, 20)).min(1).max(3),
    body: markdown(200, 20_000),
  })
  .strict();
export const faqGuidePayloadSchema = z
  .discriminatedUnion('kind', [faqPayloadSchema, guidePayloadSchema])
  .refine((value) => value.sourceType !== 'official' || value.sources.length > 0, {
    path: ['sources'],
    message: '官方来源内容至少需要一个来源',
  });

export const quickFixPayloadSchema = z
  .object({
    type: z.literal('quick_fix'),
    pagePath: pagePathSchema,
    anchor: line(1, 120).optional(),
    issue: z.enum(['typo', 'outdated', 'broken_link', 'wrong_fact', 'other']),
    baseCommit: commitSchema,
    baseSha256: sha256Schema,
    quote: z.string().min(1).max(500).optional(), // exact source text, not trimmed
    replacement: z.string().max(500).optional(),
    comment: text(5, 300),
    referenceUrl: httpsUrlSchema.optional(), // replacement link or evidence
    note,
  })
  .strict()
  .refine((value) => value.replacement === undefined || value.quote !== undefined, {
    path: ['quote'],
    message: '填写“改为”时必须选择原文',
  })
  .refine((value) => value.replacement === undefined || value.replacement !== value.quote, {
    path: ['replacement'],
    message: '改后内容与原文相同',
  });

// The route reads `type` first, then parses only the matching schema, so error paths stay precise.
export const payloadSchemaByType = {
  course_material: courseMaterialPayloadSchema,
  event_entry: eventEntryPayloadSchema,
  page_revision: pageRevisionPayloadSchema,
  faq_guide: faqGuidePayloadSchema,
  quick_fix: quickFixPayloadSchema,
} as const;
export type SubmissionType = keyof typeof payloadSchemaByType;
export type PayloadOf<T extends SubmissionType> = z.infer<(typeof payloadSchemaByType)[T]>;
export type SubmissionPayload = { [T in SubmissionType]: PayloadOf<T> }[SubmissionType];

// A draft may be incomplete: only `type` is checked, plus 400 KiB of JSON and nesting depth 6.
export const draftPayloadSchema = z
  .object({
    type: z.enum(['course_material', 'event_entry', 'page_revision', 'faq_guide', 'quick_fix']),
  })
  .passthrough();
const creditMode = z.enum(['public', 'anonymous']);
export const createSubmissionSchema = z
  .object({ creditMode: creditMode.default('public'), payload: draftPayloadSchema })
  .strict();
export const updateSubmissionSchema = z
  .object({
    lockVersion: z.number().int().min(1),
    creditMode: creditMode.optional(),
    payload: draftPayloadSchema.optional(),
  })
  .strict();
export const submitSubmissionSchema = z
  .object({
    lockVersion: z.number().int().min(1),
    confirmPrivacy: z.literal(true),
    confirmLicense: z.literal(true),
  })
  .strict();

export function titleOf(payload: SubmissionPayload): string {
  switch (payload.type) {
    case 'faq_guide':
      return payload.kind === 'faq' ? payload.question : payload.title;
    case 'page_revision':
      return payload.summary;
    case 'quick_fix':
      return `快速纠错：${[...payload.comment.replace(/\s+/g, ' ')].slice(0, 50).join('')}`;
    default:
      return payload.title;
  }
}

// Key of the thing being changed; used by collision checks.
export function targetKeyOf(payload: SubmissionPayload): string {
  if (payload.type === 'course_material') return payload.courseKey;
  if (payload.type === 'event_entry') return payload.slug;
  return pagePathOf(payload);
}

// Page that receives the contributor credit and is used by the merge rule (B4.6a).
export function pagePathOf(payload: SubmissionPayload): string {
  switch (payload.type) {
    case 'course_material':
      return `/materials/${payload.courseKey}`;
    case 'event_entry':
      return `/events/${payload.slug}`;
    case 'faq_guide':
      return payload.kind === 'faq' ? payload.target : `/${payload.section}/${payload.slug}`;
    default:
      return payload.pagePath;
  }
}

export function docFileOf(pagePath: string): string {
  return `docs${pagePath.endsWith('/') ? `${pagePath}index` : pagePath}.md`;
}

export function pagePathOfDocFile(relativePath: string): string {
  return `/${relativePath.replace(/\.md$/, '').replace(/(^|\/)index$/, '$1')}`;
}
