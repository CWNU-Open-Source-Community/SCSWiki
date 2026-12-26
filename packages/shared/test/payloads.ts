import type { SubmissionType } from '../src/contracts/submissions';

export const uuid = '77ab4c1e-3d0a-4bb0-8d2f-1c1f8f0b9e10';
export const commit = '6c2540612ff007233d6d580cef2b3338e4205373';
export const sha256 = '0f3c'.repeat(16);

// One complete payload per form; `faq` and `guide` are the two kinds of faq_guide.
export const validPayloads = {
  course_material: {
    type: 'course_material',
    courseKey: 'computer-os',
    category: '知识点笔记',
    title: '操作系统期末复习笔记',
    description: '按章节整理的期末复习笔记，含死锁与调度例题。',
    semester: '2026-Fall',
    files: [{ attachmentId: uuid, title: '复习笔记', role: '笔记' }],
    rights: { basis: 'author', statement: '本人整理，同意公开' },
    note: '请核对第三章',
  },
  event_entry: {
    type: 'event_entry',
    title: '全国大学生测试竞赛',
    slug: 'test-contest',
    organizer: '测试竞赛组委会',
    description: '面向本科生的编程实践竞赛，按届次开放报名。',
    event: {
      kind: '学科竞赛',
      scope: 'edition',
      aliases: ['测试赛'],
      topic: '程序设计',
      eyebrow: '测试竞赛',
      tags: ['算法', '团队竞赛'],
      beginner: true,
      schedule: '待主办方公布',
      registrationOpen: '2027-03-01T09:00:00+08:00',
      registrationClose: '2027-04-01T09:00:00+08:00',
      officialUrl: 'https://example.com/contest',
      overview: {
        format: '三人组队',
        focus: '算法设计',
        preparation: '熟悉一门语言',
        deliverable: '题解',
      },
      artworkSymbol: 'code',
    },
    body: `## 参与方式\n\n${'每支队伍由三名同学组成，按照主办方当届通知完成报名。'.repeat(4)}`,
    references: ['测试竞赛章程'],
    sourceUrls: ['https://example.com/notice'],
  },
  page_revision: {
    type: 'page_revision',
    pagePath: '/start/faq',
    anchor: '报到时间',
    baseCommit: commit,
    baseSha256: sha256,
    proposedBody: '# 新生常见问题\n\n这里是修改以后的完整正文内容，长度超过二十个字符。',
    summary: '更新 2027 年报名时间',
    reason: '学校发布了新的通知',
    sourceUrls: ['https://example.com/notice'],
  },
  faq: {
    type: 'faq_guide',
    kind: 'faq',
    sourceType: 'experience',
    sources: [],
    target: '/faq/community',
    question: '宿舍晚上几点断网',
    answer: '以宿舍楼当天通知为准，通常不会断网。',
  },
  guide: {
    type: 'faq_guide',
    kind: 'guide',
    sourceType: 'official',
    sources: [{ name: '学院通知', url: 'https://example.com/a' }],
    section: 'study',
    slug: 'compiler-basics',
    title: '编译原理入门',
    description: '整理编译原理的学习顺序与练习资料。',
    audience: ['本科生'],
    body: `## 学习顺序\n\n${'先学习词法分析，再学习语法分析，最后完成一个小型编译器。'.repeat(10)}`,
  },
  quick_fix: {
    type: 'quick_fix',
    pagePath: '/start/faq',
    issue: 'outdated',
    baseCommit: commit,
    baseSha256: sha256,
    quote: '9 月 1 日',
    replacement: '9 月 3 日',
    comment: '以学校最新通知为准',
    referenceUrl: 'https://example.com/calendar',
  },
} as const;
export type PayloadName = keyof typeof validPayloads;
export const typeOf = (name: PayloadName): SubmissionType => validPayloads[name].type;

/** Copy with one value replaced; `undefined` removes the key. */
export function withValue(source: unknown, path: string, value: unknown): unknown {
  const copy = structuredClone(source) as Record<string, unknown>;
  const keys = path.split('.');
  const last = keys.pop()!;
  const parent = keys.reduce((node, key) => node[key] as Record<string, unknown>, copy);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy;
}
