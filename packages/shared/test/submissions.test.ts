import { describe, expect, it } from 'vitest';
import { eventSchema } from '../../../docs/.vitepress/event-schema';
import {
  createSubmissionSchema,
  docFileOf,
  draftPayloadSchema,
  httpsUrlSchema,
  pagePathOf,
  pagePathOfDocFile,
  pagePathSchema,
  payloadSchemaByType,
  submitSubmissionSchema,
  targetKeyOf,
  titleOf,
  updateSubmissionSchema,
  type SubmissionPayload,
} from '../src/contracts/submissions';
import { submissionTypes } from '../src/enums';
import { typeOf, uuid, validPayloads, withValue, type PayloadName } from './payloads';

const names = Object.keys(validPayloads) as PayloadName[];
const parse = (name: PayloadName, value: unknown) =>
  payloadSchemaByType[typeOf(name)].safeParse(value);
const parsed = (name: PayloadName) => {
  const result = parse(name, validPayloads[name]);
  if (!result.success) throw new Error(result.error.message);
  return result.data as SubmissionPayload;
};
const issuePaths = (name: PayloadName, value: unknown) =>
  parse(name, value).error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('payload schemas', () => {
  it('has one schema per submission type', () =>
    expect(Object.keys(payloadSchemaByType)).toEqual([...submissionTypes]));

  it.each(names)('accepts a complete %s payload unchanged', (name) => {
    expect(parsed(name)).toEqual(validPayloads[name]);
  });

  it.each(names)('rejects unknown keys and a wrong type in %s', (name) => {
    expect(parse(name, { ...validPayloads[name], extra: 1 }).success).toBe(false);
    expect(parse(name, { ...validPayloads[name], type: 'other' }).success).toBe(false);
  });

  const optional: Record<PayloadName, string[]> = {
    course_material: ['semester', 'files.0.role', 'note'],
    event_entry: ['event.registrationOpen', 'event.registrationClose', 'event.officialUrl'],
    page_revision: ['anchor', 'sourceUrls'],
    faq: ['sources'],
    guide: [],
    quick_fix: ['replacement', 'referenceUrl'],
  };
  it.each(names)('requires every other field of %s', (name) => {
    for (const path of optional[name])
      expect(parse(name, withValue(validPayloads[name], path, undefined)).success, path).toBe(true);
    for (const key of Object.keys(validPayloads[name])) {
      if (optional[name].includes(key)) continue;
      expect(parse(name, withValue(validPayloads[name], key, undefined)).success, key).toBe(false);
    }
  });

  it.each([
    // course_material
    ['course_material', 'courseKey', 'Computer-OS'],
    ['course_material', 'courseKey', 'x'],
    ['course_material', 'title', '笔'],
    ['course_material', 'title', '长'.repeat(61)],
    ['course_material', 'description', '太短'],
    ['course_material', 'semester', '2026-Autumn'],
    ['course_material', 'files', []],
    ['course_material', 'files', Array(6).fill({ attachmentId: uuid, title: '文件' })],
    ['course_material', 'files.0.attachmentId', 'not-a-uuid'],
    ['course_material', 'rights.basis', 'unknown'],
    ['course_material', 'note', '长'.repeat(501)],
    // event_entry
    ['event_entry', 'title', '短'],
    ['event_entry', 'slug', '../etc'],
    ['event_entry', 'slug', 'double--dash'],
    ['event_entry', 'event.kind', '讲座'],
    ['event_entry', 'event.topic', '其他'],
    ['event_entry', 'event.aliases', []],
    ['event_entry', 'event.tags', ['一', '二', '三', '四', '五']],
    ['event_entry', 'event.beginner', 'yes'],
    ['event_entry', 'event.registrationOpen', '2027-03-01 09:00'],
    ['event_entry', 'event.officialUrl', 'http://example.com'],
    ['event_entry', 'body', '太短'],
    ['event_entry', 'references', []],
    ['event_entry', 'sourceUrls', []],
    // page_revision
    ['page_revision', 'pagePath', 'start/faq'],
    ['page_revision', 'baseCommit', '6c25406'],
    ['page_revision', 'baseSha256', 'A'.repeat(64)],
    ['page_revision', 'proposedBody', '短'],
    ['page_revision', 'proposedBody', 'x'.repeat(100_001)],
    ['page_revision', 'sourceUrls', Array(6).fill('https://example.com')],
    // faq_guide
    ['faq', 'target', '/about/faq'],
    ['faq', 'question', '几点'],
    ['faq', 'kind', 'other'],
    ['guide', 'section', 'services'],
    ['guide', 'audience', []],
    ['guide', 'body', '太短'],
    ['guide', 'sources', [{ name: '通知', url: 'javascript:alert(1)' }]],
    // quick_fix
    ['quick_fix', 'issue', 'spam'],
    ['quick_fix', 'comment', '改'],
    ['quick_fix', 'quote', ''],
    ['quick_fix', 'replacement', 'x'.repeat(501)],
  ] as const)('%s rejects an invalid %s', (name, path, value) => {
    const paths = issuePaths(name, withValue(validPayloads[name], path, value));
    expect(paths.some((issue) => issue.startsWith(path))).toBe(true);
  });

  it('applies the rules that span several fields', () => {
    const material = validPayloads.course_material;
    const publicSource = { basis: 'public_source', statement: '官网允许转载' };
    expect(issuePaths('course_material', { ...material, rights: publicSource })).toEqual([
      'rights.sourceUrl',
    ]);
    const complete = { ...publicSource, sourceName: '官网', sourceUrl: 'https://example.com/' };
    expect(parse('course_material', { ...material, rights: complete }).success).toBe(true);

    expect(issuePaths('guide', { ...validPayloads.guide, sources: [] })).toEqual(['sources']);

    const fix = validPayloads.quick_fix;
    expect(issuePaths('quick_fix', withValue(fix, 'quote', undefined))).toEqual(['quote']);
    expect(issuePaths('quick_fix', { ...fix, replacement: fix.quote })).toEqual(['replacement']);
    expect(parse('quick_fix', { ...fix, replacement: '' }).success).toBe(true); // deletion
  });

  it('accepts the one-letter course key only for c', () => {
    const material = validPayloads.course_material;
    expect(parse('course_material', { ...material, courseKey: 'c' }).success).toBe(true);
  });

  it('trims single-line fields but keeps the quoted source text exact', () => {
    const material = { ...validPayloads.course_material, title: '  复习笔记  ' };
    expect(parse('course_material', material).data).toMatchObject({ title: '复习笔记' });
    const fix = { ...validPayloads.quick_fix, quote: '  9 月 1 日 ' };
    expect(parse('quick_fix', fix).data).toMatchObject({ quote: '  9 月 1 日 ' });
  });

  it.each(['<', '>', '{', '}', '`', '\n', '\u0000', '\u2028', '\u202e', '\u2066'])(
    'refuses %j in every published single-line field',
    (char) => {
      const fields: Array<[PayloadName, string]> = [
        ['course_material', 'title'],
        ['course_material', 'description'],
        ['course_material', 'files.0.title'],
        ['course_material', 'files.0.role'],
        ['event_entry', 'title'],
        ['event_entry', 'organizer'],
        ['event_entry', 'event.schedule'],
        ['event_entry', 'event.overview.focus'],
        ['page_revision', 'summary'],
        ['faq', 'question'],
        ['guide', 'title'],
        ['guide', 'sources.0.name'],
      ];
      for (const [name, path] of fields) {
        const value = withValue(validPayloads[name], path, `正常内容${char}正常内容`);
        expect(issuePaths(name, value), `${name} ${path}`).toContain(path);
      }
    },
  );

  it('produces event data that eventSchema accepts', () => {
    const payload = parsed('event_entry');
    if (payload.type !== 'event_entry') throw new Error('unreachable');
    const { artworkSymbol, ...event } = payload.event;
    const result = eventSchema.safeParse({
      ...event,
      cover: 'code',
      checked: '2026-12-26',
      order: 99,
      artwork: {
        alt: '主题图示',
        kind: 'theme',
        source: '本站',
        surface: 'light',
        symbol: artworkSymbol,
      },
    });
    expect(result.error?.issues ?? []).toEqual([]);
  });
});

describe('httpsUrlSchema', () => {
  it.each([
    'http://example.com',
    'javascript:alert(1)',
    'https://user@example.com',
    'https://user:pass@example.com',
    'https://[::1]/',
    `https://example.com/${'a'.repeat(500)}`,
  ])('rejects %s', (value) => expect(httpsUrlSchema.safeParse(value).success).toBe(false));

  // refine() also runs after url() has failed, so it must not throw on a value `new URL` refuses.
  it.each(['', 'example.com', '//example.com', 'https://'])(
    'returns an issue for the unparsable value %j',
    (value) => expect(httpsUrlSchema.safeParse(value).success).toBe(false),
  );

  it('stores the canonical form with no character that could end a Markdown link', () => {
    expect(httpsUrlSchema.parse('https://EXAMPLE.com')).toBe('https://example.com/');
    const stored = httpsUrlSchema.parse('https://example.com/a(b)<c>[d]{e}`f\'g"h\\i|j^k l?q=(1)');
    expect(stored).not.toMatch(/[()<>[\]{}`|'"\\^\s]/);
    expect(httpsUrlSchema.parse(stored)).toBe(stored);
  });
});

describe('request schemas', () => {
  it('accepts an incomplete draft but not an unknown type', () => {
    expect(draftPayloadSchema.parse({ type: 'quick_fix', comment: '' })).toEqual({
      type: 'quick_fix',
      comment: '',
    });
    expect(draftPayloadSchema.safeParse({ type: 'essay' }).success).toBe(false);
    expect(createSubmissionSchema.parse({ payload: { type: 'faq_guide' } }).creditMode).toBe(
      'public',
    );
    expect(createSubmissionSchema.safeParse({ payload: {} }).success).toBe(false);
    expect(
      createSubmissionSchema.safeParse({ payload: { type: 'faq_guide' }, title: 'x' }).success,
    ).toBe(false);
  });

  it('requires the lock version and both confirmations', () => {
    expect(updateSubmissionSchema.safeParse({ lockVersion: 1 }).success).toBe(true);
    expect(updateSubmissionSchema.safeParse({ creditMode: 'anonymous' }).success).toBe(false);
    const submit = { lockVersion: 1, confirmPrivacy: true, confirmLicense: true };
    expect(submitSubmissionSchema.safeParse(submit).success).toBe(true);
    for (const patch of [{ lockVersion: 0 }, { confirmPrivacy: false }, { confirmLicense: false }])
      expect(submitSubmissionSchema.safeParse({ ...submit, ...patch }).success).toBe(false);
  });
});

describe('derived values', () => {
  it.each([
    ['course_material', '操作系统期末复习笔记', 'computer-os', '/materials/computer-os'],
    ['event_entry', '全国大学生测试竞赛', 'test-contest', '/events/test-contest'],
    ['page_revision', '更新 2027 年报名时间', '/start/faq', '/start/faq'],
    ['faq', '宿舍晚上几点断网', '/faq/community', '/faq/community'],
    ['guide', '编译原理入门', '/study/compiler-basics', '/study/compiler-basics'],
    ['quick_fix', '快速纠错：以学校最新通知为准', '/start/faq', '/start/faq'],
  ] as const)('%s', (name, title, targetKey, pagePath) => {
    const payload = parsed(name);
    expect([titleOf(payload), targetKeyOf(payload), pagePathOf(payload)]).toEqual([
      title,
      targetKey,
      pagePath,
    ]);
    expect(pagePathSchema.safeParse(pagePath).success).toBe(true);
  });

  it('cuts a long comment by code points and joins its lines', () => {
    const comment = `第一行\n第二行 ${'😀'.repeat(60)}`;
    const title = titleOf({ ...parsed('quick_fix'), comment } as SubmissionPayload);
    expect(title.startsWith('快速纠错：第一行 第二行 😀')).toBe(true);
    expect([...title]).toHaveLength(5 + 50);
    expect(() => encodeURIComponent(title)).not.toThrow(); // no half surrogate pair
  });

  it.each([
    ['/start/faq', 'docs/start/faq.md', 'start/faq.md'],
    ['/start/', 'docs/start/index.md', 'start/index.md'],
    ['/', 'docs/index.md', 'index.md'],
    ['/study/index-basics', 'docs/study/index-basics.md', 'study/index-basics.md'],
  ])('maps %s to %s and back', (pagePath, docFile, relativePath) => {
    expect(docFileOf(pagePath)).toBe(docFile);
    expect(pagePathOfDocFile(relativePath)).toBe(pagePath);
  });

  it.each([
    '/start/faq.html',
    '/start/../faq',
    '/start/faq#x',
    '//evil/x',
    '/Start/',
    '/start//x',
    '/',
  ])('refuses the page path %s', (value) =>
    expect(pagePathSchema.safeParse(value).success).toBe(false),
  );
});
