import { payloadSchemaByType, type SubmissionType } from '@scswiki/shared';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import { eventSchema } from '../../../docs/.vitepress/event-schema';
import { uuid, validPayloads, withValue } from '../../shared/test/payloads';
import { formatFor, tools, type ToolName } from '../src/mcp/schemas';
import { toolInputs } from '../src/mcp/tools';

const ajv = new Ajv2020({ strict: false })
  .addFormat('uuid', /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i)
  .addFormat(
    'date-time',
    (value) =>
      /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/.test(value) &&
      Number.isFinite(Date.parse(value)),
  );

function validPayload(type: SubmissionType, value: unknown) {
  const parsed = payloadSchemaByType[type].safeParse(value);
  if (!parsed.success) return false;
  return (
    parsed.data.type !== 'event_entry' ||
    eventSchema.safeParse({
      ...parsed.data.event,
      cover: 'code',
      checked: new Date().toISOString().slice(0, 10),
      order: 0,
    }).success
  );
}

// Mutate one field at a time, including nested objects, lists and list entries.
function* variants(value: object, prefix = ''): Generator<[string, unknown]> {
  for (const [key, item] of Object.entries(value)) {
    const path = prefix + key;
    if (!Array.isArray(value)) yield [path, undefined];
    yield [path, null];
    yield [path, ''];
    if (typeof item === 'string') yield [path, '长'.repeat(100_001)];
    if (typeof item === 'number') {
      for (const number of [-1, 0, 1.5, 21, 51, 100_001]) yield [path, number];
    }
    if (Array.isArray(item)) {
      yield [path, []];
      yield [path, Array(11).fill(item[0])];
    }
    if (item && typeof item === 'object') yield* variants(item, path + '.');
  }
}

function parity(schema: object, example: object, accepts: (value: unknown) => boolean) {
  const matches = ajv.compile(schema);
  expect(matches(example)).toBe(true);
  expect(accepts(example)).toBe(true);
  for (const [path, value] of [...variants(example), ['extra', true] as const]) {
    const changed = withValue(example, path, value);
    expect(matches(changed), path + ' / ' + String(value).slice(0, 20)).toBe(accepts(changed));
  }
}

describe('稿件格式与共享校验规则', () => {
  for (const [form, example] of Object.entries(validPayloads)) {
    it(form, () => {
      const { schema, example: returned, rules } = formatFor(example.type);
      expect(returned).toEqual(example.type === 'faq_guide' ? validPayloads.faq : example);
      expect(rules.join('')).toContain('scswiki_get_page_source');
      parity(schema, example, (value) => validPayload(example.type, value));
    });
  }

  it('额外的授权与时间条件', () => {
    const material = validPayloads.course_material;
    const partial = { ...material, rights: { ...material.rights, basis: 'public_source' } };
    const { schema } = formatFor('course_material');
    expect(ajv.validate(schema, partial)).toBe(false);
    expect(validPayload('course_material', partial)).toBe(false);
    const complete = {
      ...partial,
      rights: { ...partial.rights, sourceName: '公开资料', sourceUrl: 'https://example.com/a' },
    };
    parity(schema, complete, (value) => validPayload('course_material', value));

    const unclosed = withValue(validPayloads.event_entry, 'event.registrationClose', undefined);
    expect(payloadSchemaByType.event_entry.safeParse(unclosed).success).toBe(true);
    expect(validPayload('event_entry', unclosed)).toBe(false);
    expect(ajv.validate(formatFor('event_entry').schema, unclosed)).toBe(false);
  });
});

// Cross-field upload and bodyPath constraints are tested at the tool boundary.
const examples = {
  scswiki_whoami: {},
  scswiki_search: { query: '🔎'.repeat(80), kind: 'event', limit: 8 },
  scswiki_list_courses: { courseKey: 'computer-os' },
  scswiki_get_page_source: { page: '/start/faq', offset: 0, maxChars: 60000 },
  scswiki_validate_submission: { type: 'faq_guide', payload: {}, bodyPath: 'answer.md' },
  scswiki_upload_attachment: {
    submissionId: uuid,
    filePath: 'file.pdf',
    replaceAttachmentId: uuid,
  },
  scswiki_submit_contribution: {
    payload: { type: 'faq_guide' },
    bodyPath: 'post.md',
    creditMode: 'public',
    submit: true,
    confirmPrivacy: true,
    confirmLicense: true,
  },
  scswiki_list_my_submissions: {
    submissionId: uuid,
    status: 'draft',
    type: 'quick_fix',
    limit: 20,
    cursor: 'next',
  },
  scswiki_revise_submission: {
    submissionId: uuid,
    lockVersion: 2,
    payload: {},
    bodyPath: 'post.md',
    creditMode: 'anonymous',
    submit: false,
    confirmPrivacy: false,
    confirmLicense: false,
  },
} satisfies Record<ToolName, object>;

describe('工具参数与公开 JSON Schema', () => {
  for (const tool of tools) {
    it(tool.name, () => {
      const accepts = (value: unknown) => toolInputs[tool.name].safeParse(value).success;
      expect(tool.annotations.openWorldHint).toBe(false);
      expect(Object.keys(tool.inputSchema)).not.toContain('oneOf');
      parity(tool.inputSchema, examples[tool.name], accepts);
      if (tool.name === 'scswiki_upload_attachment')
        parity(tool.inputSchema, { attachmentId: uuid }, accepts);
    });
  }
});
