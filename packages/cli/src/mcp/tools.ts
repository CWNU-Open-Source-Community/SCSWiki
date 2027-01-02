import {
  ROUTES,
  catalogCoursesResponseSchema,
  catalogKinds,
  catalogSearchQuerySchema,
  catalogSearchResponseSchema,
  creditModes,
  draftPayloadSchema,
  submissionResponseSchema,
  submissionStatuses,
  submissionsResponseSchema,
  submissionTypes,
  uuidSchema,
  whoamiResponseSchema,
} from '@scswiki/shared';
import { z } from 'zod';
import { type Api, CliError, redact } from '../core/api';
import { contribute, uploadAttachment, uploadHint } from '../core/contribute';
import { readBody } from '../core/files';
import { validate } from '../core/validate';
import { formatFor, type ToolName } from './schemas';

// JSON Schema counts Unicode code points, not UTF-16 code units.
const text = (max: number, min = 1) =>
  z.string().refine((value) => {
    const length = Array.from(value).length;
    return min <= length && length <= max;
  });
const payload = z.object({}).passthrough();
const bodyPath = text(1000).optional();
const creditMode = z.enum(creditModes);
const confirm = {
  bodyPath,
  submit: z.boolean().default(false),
  confirmPrivacy: z.boolean().default(false),
  confirmLicense: z.boolean().default(false),
};

export const toolInputs = {
  scswiki_whoami: z.object({}).strict(),
  scswiki_search: z
    .object({
      query: text(80),
      kind: z.enum(['all', ...catalogKinds]).default('all'),
      limit: z.number().int().min(1).max(20).default(8),
    })
    .strict(),
  scswiki_list_courses: z
    .object({
      courseKey: z
        .string()
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .max(48)
        .optional(),
    })
    .strict(),
  scswiki_get_page_source: z
    .object({
      page: text(200, 2),
      offset: z.number().int().min(0).default(0),
      maxChars: z.number().int().min(1000).max(100000).default(60000),
    })
    .strict(),
  scswiki_validate_submission: z
    .object({
      type: z.enum(submissionTypes),
      payload: payload.optional(),
      bodyPath,
    })
    .strict(),
  scswiki_upload_attachment: z
    .object({
      submissionId: uuidSchema.optional(),
      filePath: text(1000).optional(),
      attachmentId: uuidSchema.optional(),
      replaceAttachmentId: uuidSchema.optional(),
    })
    .strict(),
  scswiki_submit_contribution: z
    .object({
      payload: draftPayloadSchema,
      creditMode: creditMode.default('public'),
      ...confirm,
    })
    .strict(),
  scswiki_list_my_submissions: z
    .object({
      submissionId: uuidSchema.optional(),
      status: z.enum(submissionStatuses).optional(),
      type: z.enum(submissionTypes).optional(),
      limit: z.number().int().min(1).max(50).default(20),
      cursor: text(500).optional(),
    })
    .strict(),
  scswiki_revise_submission: z
    .object({
      submissionId: uuidSchema,
      lockVersion: z.number().int().min(1),
      payload: payload.optional(),
      creditMode: creditMode.optional(),
      ...confirm,
    })
    .strict(),
} satisfies Record<ToolName, z.ZodTypeAny>;

export function isTool(name: unknown): name is ToolName {
  return typeof name === 'string' && Object.hasOwn(toolInputs, name);
}

async function fillBody(
  api: Api,
  allowDirs: string[],
  { payload, bodyPath }: { payload?: Record<string, unknown>; bodyPath?: string },
) {
  if (!bodyPath) return payload;
  let field: string;
  if (payload?.type === 'page_revision') field = 'proposedBody';
  else if (
    payload?.type === 'event_entry' ||
    (payload?.type === 'faq_guide' && payload.kind === 'guide')
  )
    field = 'body';
  else if (payload?.type === 'faq_guide' && payload.kind === 'faq') field = 'answer';
  else
    throw new CliError(
      'validation_failed',
      'bodyPath 要与页面修改、活动、指南或问答的 payload 一起使用。',
    );
  if (Object.hasOwn(payload, field))
    throw new CliError('validation_failed', '不能同时提供 bodyPath 和 payload.' + field + '。');
  return { ...payload, [field]: await readBody(bodyPath, allowDirs, api.signal) };
}

async function execute(api: Api, allowDirs: string[], name: ToolName, args: object) {
  switch (name) {
    case 'scswiki_whoami':
      toolInputs[name].parse(args);
      return api.request(ROUTES.meWhoami, whoamiResponseSchema);
    case 'scswiki_search': {
      const { query: q, kind, limit } = toolInputs[name].parse(args);
      const query = catalogSearchQuerySchema.parse({ q, kind, limit });
      return api.request(ROUTES.catalogSearch, catalogSearchResponseSchema, { query });
    }
    case 'scswiki_list_courses': {
      const { courseKey } = toolInputs[name].parse(args);
      const { items } = await api.request(ROUTES.catalogCourses, catalogCoursesResponseSchema);
      if (!courseKey) {
        return {
          items: items.map(({ courseKey, title, categories }) => ({
            courseKey,
            title,
            categories: categories.map((c) => c.title),
          })),
        };
      }
      const course = items.find((c) => c.courseKey === courseKey);
      if (!course) throw new CliError('course_not_found', '没有找到该课程。');
      return course;
    }
    case 'scswiki_get_page_source': {
      const { page, offset, maxChars } = toolInputs[name].parse(args);
      const source = await api.page(page);
      const chars = Array.from(source.body);
      const end = offset + maxChars;
      return {
        ...source,
        body: chars.slice(offset, end).join(''),
        totalChars: chars.length,
        nextOffset: end < chars.length ? end : null,
      };
    }
    case 'scswiki_validate_submission': {
      const input = toolInputs[name].parse(args);
      const draft = await fillBody(api, allowDirs, input);
      return draft ? validate(api, input.type, draft) : formatFor(input.type);
    }
    case 'scswiki_upload_attachment': {
      const input = toolInputs[name].parse(args);
      const { attachmentId, submissionId, filePath, replaceAttachmentId } = input;
      if (
        attachmentId ? submissionId || filePath || replaceAttachmentId : !submissionId || !filePath
      ) {
        throw new CliError(
          'validation_failed',
          '查询上传请单独传 attachmentId。开始上传请传 submissionId 和 filePath，替换时可加 replaceAttachmentId。',
        );
      }
      return uploadAttachment(api, input, allowDirs);
    }
    case 'scswiki_submit_contribution':
    case 'scswiki_revise_submission': {
      const input = toolInputs[name].parse(args);
      const { bodyPath, ...options } = input;
      return contribute(api, { ...options, payload: await fillBody(api, allowDirs, input) });
    }
    case 'scswiki_list_my_submissions': {
      const { submissionId, ...query } = toolInputs[name].parse(args);
      return submissionId
        ? api.request(ROUTES.submission(submissionId), submissionResponseSchema)
        : api.request(ROUTES.submissions, submissionsResponseSchema, { query });
    }
  }
}

function toolError(error: unknown) {
  if (error instanceof z.ZodError) {
    const fields = error.issues.map((i) => i.path.join('.')).filter(Boolean);
    return {
      code: 'validation_failed',
      message:
        '请按工具格式检查参数' + (fields.length ? '（' + fields.join('、') + '）' : '') + '。',
      retryable: false,
    };
  }
  if (!(error instanceof CliError))
    return { code: 'internal_error', message: '工具执行失败。', retryable: true };
  const { code, retryable, details, requestId } = error;
  let message = error.message;
  if (code === 'unsafe_credentials') message = '请在终端检查凭据的所有者与权限（chmod 600）。';
  if (code === 'attachment_limit' && !message.includes('replaceAttachmentId'))
    message += '替换文件可用 replaceAttachmentId。';
  if (
    (code === 'base_outdated' || code === 'base_mismatch') &&
    !message.includes('scswiki_get_page_source')
  )
    message += '请重新调用 scswiki_get_page_source。';
  return { code, message, retryable, details, requestId };
}

function result(value: object, isError: boolean, hint?: string) {
  // A draft or page may itself quote a credential. Scrub that before making either representation.
  const text = JSON.stringify(value, (_key, v) => {
    if (typeof v !== 'string') return v;
    return v.replace(
      /scs_pat_[A-Za-z0-9_-]{43}|https?:\/\/[^\s?<>"]+\?[^\s<>"]*(?:signature|credential|token|sig)=[^\s<>"]*/gi,
      redact,
    );
  });
  const content = [{ type: 'text', text }];
  if (hint) content.push({ type: 'text', text: hint });
  return { structuredContent: JSON.parse(text), content, isError };
}

export async function callTool(api: Api, allowDirs: string[], name: ToolName, args: object) {
  try {
    const value = await execute(api, allowDirs, name, args);
    const failed =
      ('ok' in value && !value.ok) ||
      ('state' in value && ['failed', 'rejected'].includes(value.state));
    let hint: string | undefined;
    if ('nextOffset' in value && value.nextOffset !== null)
      hint =
        '继续用 nextOffset 作为 offset 读完正文，再撰写 page_revision。局部纠错可用 quick_fix。';
    else if ('rejectCode' in value) hint = uploadHint(value);
    else if (name === 'scswiki_submit_contribution' && 'warnings' in value) {
      const dupWarn = value.warnings.find((w) => w.code === 'open_changes_requested');
      if (dupWarn) hint = dupWarn.message;
    }
    return result(value, failed, hint);
  } catch (error) {
    return result({ error: toolError(error) }, true);
  }
}
