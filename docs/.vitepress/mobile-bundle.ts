import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import fg from 'fast-glob';
import matter from 'gray-matter';
import MarkdownIt from 'markdown-it';
import { createMarkdownRenderer, type UserConfig } from 'vitepress';
import { courseAliases } from './course-search';
import electives from './data/electives-2026-2027-1.json';
import { eventSchema, type EventInfo } from './event-schema';
import { courseMaterials, type CourseMaterials } from './materials';
import materialSizes from './materials-sizes.data';
import {
  MOBILE_APP_RELEASE_FILE,
  MOBILE_APP_RELEASE_MANIFEST,
  serializeMobileAppReleaseManifest,
  type MobileAppReleaseManifest,
} from './mobile-app-release';
import { resolvePageSourcesCommit, shouldIncludePageSource } from './page-sources';
import { isPrivatePageUrl } from './private-pages';
import { aboutSection, siteSections } from './site-map';

type VitePlugin = NonNullable<NonNullable<UserConfig['vite']>['plugins']>[number];
type DevServerLike = {
  config: { base: string };
  middlewares: {
    use(
      fn: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => void,
    ): void;
  };
};

export const MOBILE_BUNDLE_DIR = '/mobile-bundle/v1/';
export const SITE_ORIGIN = 'https://scswiki.com';
export const majorIds = ['cs', 'se', 'ai', 'net'] as const;
export const gradeIds = ['grade1', 'grade2', 'grade3', 'grade4'] as const;
export const goalIds = ['exam', 'algo', 'research', 'postgrad', 'career', 'campus'] as const;
export type MajorId = (typeof majorIds)[number];
export type GradeId = (typeof gradeIds)[number];
export type GoalId = (typeof goalIds)[number];
export type MobileCategory =
  | '课程资料'
  | '校园生活'
  | '办事指南'
  | '竞赛科研'
  | '升学就业'
  | '学院师资'
  | '关于本站';

type Tags = { majors: MajorId[]; grades: GradeId[]; goals: GoalId[] };
export type MobileHeading = { level: number; text: string; anchor: string };
export type MobileArticle = Tags & {
  path: string;
  title: string;
  category: MobileCategory;
  summary: string;
  cleanMarkdown: string;
  searchText: string;
  headings: MobileHeading[];
  contentType: string;
  status: string;
  placeholder: boolean;
  audience: string[];
  sources: { name: string; url: string }[];
  courseId: string | null;
  eventId: string | null;
};
export type MobileMaterial = {
  id: string;
  title: string;
  group: string;
  resource: string;
  role: string;
  status: string;
  format: string;
  url: string;
  sizeBytes: number;
  sha256: string | null;
  inApp: boolean;
};
export type MobileCurriculumEntry = {
  major: MajorId;
  semester: number;
  credits: number;
  requirement: string;
  courseName: string;
};
export type MobileCourse = {
  id: string;
  path: string;
  title: string;
  aliases: string[];
  kind: 'major' | 'foundation' | 'general' | 'extension';
  majorTags: MajorId[];
  gradeTags: GradeId[];
  goalTags: GoalId[];
  curriculum: MobileCurriculumEntry[];
  materials: MobileMaterial[];
};
export type MobileEvent = EventInfo & {
  id: string;
  path: string;
  title: string;
  description: string;
  goals: GoalId[];
};
export type MobileBundle = {
  schemaVersion: 1;
  majors: { id: MajorId; label: string; shortLabel: string; curriculumPath: string | null }[];
  goalPins: Record<GoalId, { path: string; tag: string }[]>;
  articles: MobileArticle[];
  courses: MobileCourse[];
  events: MobileEvent[];
  quickLinks: {
    id: string;
    title: string;
    subtitle: string;
    icon: 'clock' | 'clipboard' | 'trophy' | 'users';
    target: { type: 'article' | 'category'; value: string };
  }[];
};
export type MobileManifest = {
  schemaVersion: 1;
  generatedAt: string;
  gitCommit: string;
  bundleSha256: string;
  bundleBytes: number;
  counts: { articles: number; courses: number; materials: number; events: number };
};

// ---------------------------------------------------------------- persona data

const majors: MobileBundle['majors'] = [
  { id: 'cs', label: '计算机科学与技术', shortLabel: '计科', curriculumPath: '/course/jk' },
  { id: 'se', label: '软件工程', shortLabel: '软件工程', curriculumPath: '/course/rg' },
  { id: 'ai', label: '人工智能', shortLabel: '人工智能', curriculumPath: null },
  { id: 'net', label: '网络工程 / 物联网', shortLabel: '网工 / 物联网', curriculumPath: null },
];
// The three published plans. Only cs and se are persona majors with an exact plan.
const plans = [
  { file: 'course/jk.md', major: 'cs' },
  { file: 'course/rg.md', major: 'se' },
  { file: 'course/wa.md', major: null },
] as const;

type CourseRule = {
  names: string[]; // exact names in the plan tables
  kind: MobileCourse['kind'];
  aliases: string[];
  goals: GoalId[];
};
export const courseRules: Record<string, CourseRule> = {
  'computer-organization': {
    names: ['计算机组成原理'],
    kind: 'major',
    aliases: ['计组'],
    goals: ['exam', 'postgrad'],
  },
  'computer-network': {
    names: ['计算机网络原理'],
    kind: 'major',
    aliases: ['计网', '计算机网络'],
    goals: ['exam', 'postgrad'],
  },
  'database-theory': {
    names: ['数据库系统原理'],
    kind: 'major',
    aliases: ['数据库'],
    goals: ['exam'],
  },
  'discrete-mathematics': {
    names: ['离散数学'],
    kind: 'foundation',
    aliases: ['离散'],
    goals: ['exam'],
  },
  'computer-os': {
    names: ['计算机操作系统'],
    kind: 'major',
    aliases: ['操作系统', 'OS'],
    goals: ['exam', 'postgrad'],
  },
  'advanced-math': {
    names: ['高等数学A类（上）', '高等数学A类（下）'],
    kind: 'foundation',
    aliases: ['高数'],
    goals: ['exam', 'postgrad'],
  },
  c: {
    names: ['高级语言程序设计', '高级语言程序设计（C语言）'],
    kind: 'major',
    aliases: ['C语言', 'C程序设计'],
    goals: ['exam', 'algo'],
  },
  software: {
    names: ['软件过程与项目管理'],
    kind: 'major',
    aliases: ['软件项目管理'],
    goals: ['exam'],
  },
  physics: { names: ['大学物理'], kind: 'foundation', aliases: ['大物'], goals: ['exam'] },
  'linear-algebra': {
    names: ['线性代数A类'],
    kind: 'foundation',
    aliases: ['线代'],
    goals: ['exam', 'postgrad'],
  },
  'web-frontend': {
    names: ['Web前端设计'],
    kind: 'major',
    aliases: ['前端'],
    goals: ['exam', 'career'],
  },
  javaweb: { names: [], kind: 'extension', aliases: ['JavaWeb'], goals: ['exam', 'career'] },
  'programming-practicum-ii': {
    names: ['程序设计技能实训Ⅱ'],
    kind: 'major',
    aliases: courseAliases['programming-practicum-ii'],
    goals: ['exam', 'career'],
  },
  microcontroller: { names: [], kind: 'extension', aliases: ['单片机'], goals: ['exam'] },
  'situation-and-policy': {
    names: ['形式与政策Ⅰ', '形式与政策Ⅱ'],
    kind: 'general',
    aliases: ['形策'],
    goals: ['exam'],
  },
  'military-theory': { names: ['军事理论'], kind: 'general', aliases: ['军理'], goals: ['exam'] },
  xjp: {
    names: ['习近平新时代中国特色社会主义思想'],
    kind: 'general',
    aliases: ['习思想'],
    goals: ['exam'],
  },
  'algorithm-design': {
    names: ['算法分析与设计'],
    kind: 'major',
    aliases: ['算法'],
    goals: ['exam', 'algo'],
  },
  'probability-and-statistics': {
    names: ['概率论与数理统计A类'],
    kind: 'foundation',
    aliases: ['概率论', '概率统计'],
    goals: ['exam', 'postgrad'],
  },
  'postgraduate-408': {
    names: [],
    kind: 'extension',
    aliases: ['408', '考研408'],
    goals: ['postgrad'],
  },
};

const studyNames: Record<string, string[]> = {
  '/study/c': courseRules.c.names,
  '/study/cpp-basics': courseRules.c.names,
  '/study/web-frontend': courseRules['web-frontend'].names,
  '/study/cybersecurity-introduction': ['网络空间安全导论'],
  '/study/computational-thinking': ['计算思维'],
  '/study/computer-basic-skills': ['计算机基本技能'],
  '/study/advanced-mathematics': courseRules['advanced-math'].names,
  '/study/linear-algebra': courseRules['linear-algebra'].names,
  '/study/ds': ['数据结构'],
  '/study/ls': courseRules['discrete-mathematics'].names,
  '/study/jz': courseRules['computer-organization'].names,
  '/study/jw': courseRules['computer-network'].names,
  '/study/jc': courseRules['computer-os'].names,
};

// Every matching row is merged, in this order. An empty list means "everyone".
const articleRules: [RegExp, Partial<Tags>][] = [
  [/^\/course\/jk$/, { majors: ['cs'], goals: ['exam'] }],
  [/^\/course\/rg$/, { majors: ['se'], goals: ['exam'] }],
  [/^\/course\/xk$/, { grades: ['grade1', 'grade2', 'grade3'], goals: ['campus'] }],
  [/^\/study\//, { goals: ['exam'] }],
  [/^\/study\/(?:ds|cpp-basics|c)$/, { goals: ['algo'] }],
  [/^\/study\/(?:ds|jz|jw|jc|advanced-mathematics|linear-algebra)$/, { goals: ['postgrad'] }],
  [/^\/competitions\/algorithm$/, { goals: ['algo'] }],
  [/^\/research\//, { goals: ['research'] }],
  [/^\/teacher\/(?:jys|ssds)$/, { goals: ['research'] }],
  [/^\/teacher\/ssds$/, { goals: ['postgrad'] }],
  [/^\/development\//, { goals: ['career'] }],
  [/^\/career\/$/, { grades: ['grade3', 'grade4'], goals: ['career'] }],
  [/^\/career\/.+/, { grades: ['grade3', 'grade4'], goals: ['postgrad'] }],
  [/^\/services\/postgraduate$/, { grades: ['grade3', 'grade4'], goals: ['postgrad'] }],
  [/^\/services\/transfer-major$/, { grades: ['grade1'] }],
  [/^\/services\/(?!postgraduate$)/, { goals: ['campus'] }],
  [/^\/party\//, { goals: ['campus'] }],
  [/^\/campus\//, { goals: ['campus'] }],
  [/^\/start\//, { goals: ['campus'] }],
  [
    /^\/start\/(?!sh$|xingshu-campus-map$|faq$|financial-aid$|payment$|international-exchange$|programming-languages$)/,
    { grades: ['grade1'] },
  ],
];

const eventGoalsByTopic: Record<string, GoalId[]> = {
  程序设计: ['algo'],
  算法竞赛: ['algo'],
};

export const goalPins: MobileBundle['goalPins'] = {
  exam: [{ path: '/study/ds', tag: '重点梳理' }],
  algo: [
    { path: '/events/lanqiao', tag: '备赛路线' },
    { path: '/competitions/algorithm', tag: '入门路线' },
    { path: '/events/icpc', tag: '团队赛' },
  ],
  research: [
    { path: '/events/innovation', tag: '创新大赛' },
    { path: '/research/platforms', tag: '科研平台' },
    { path: '/teacher/jys', tag: '教师方向' },
  ],
  postgrad: [
    { path: '/career/postgraduate-exam', tag: '备考安排' },
    { path: '/services/postgraduate', tag: '推免细则' },
    { path: '/career/cwnu-cs-master', tag: '本院招生' },
  ],
  career: [
    { path: '/career/', tag: '求职准备' },
    { path: '/development/git-basics', tag: '工程基础' },
  ],
  campus: [
    { path: '/services/', tag: '流程入口' },
    { path: '/start/sh', tag: '作息门禁' },
  ],
};

const quickLinks: MobileBundle['quickLinks'] = [
  {
    id: 'schedule',
    title: '作息与门禁',
    subtitle: '熄灯断电与热水',
    icon: 'clock',
    target: { type: 'article', value: '/start/sh' },
  },
  {
    id: 'services',
    title: '办事指南',
    subtitle: '转专业与缓考证明',
    icon: 'clipboard',
    target: { type: 'category', value: '办事指南' },
  },
  {
    id: 'events',
    title: '竞赛与科研',
    subtitle: '赛事名录与组队',
    icon: 'trophy',
    target: { type: 'category', value: '竞赛科研' },
  },
  {
    id: 'faculty',
    title: '学院师资',
    subtitle: '教研室与导师方向',
    icon: 'users',
    target: { type: 'category', value: '学院师资' },
  },
];

const ordered = <T extends string>(all: readonly T[], values: Iterable<T>) => {
  const set = new Set(values);
  return all.filter((item) => set.has(item));
};
const gradeOf = (semester: number) => gradeIds[Math.min(3, Math.ceil(semester / 2) - 1)];
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type PlanRow = MobileCurriculumEntry;
type Plans = { rows: PlanRow[]; common: PlanRow[] };

// '### 模块' + '必修课…' / '选修课…' + a table of 课程名称 | 开课学期 | 学分.
export function parsePlan(markdown: string) {
  const rows: Omit<PlanRow, 'major'>[] = [];
  let module = '';
  let elective = false;
  for (const line of markdown.split('\n')) {
    const heading = /^### (.+?)\s*$/.exec(line);
    if (heading) {
      module = heading[1];
      elective = false;
    } else if (/^选修课/.test(line)) elective = true;
    else if (/^必修课/.test(line)) elective = false;
    const row = /^\|\s*(.+?)\s*\|\s*(\d+)\s*\|\s*([\d.]+)\s*\|\s*$/.exec(line);
    if (!module || !row) continue;
    const prefix = module.startsWith('通识')
      ? '通识'
      : module.startsWith('专业')
        ? '专业'
        : module.startsWith('教师')
          ? '教师教育'
          : '实践';
    rows.push({
      courseName: row[1],
      semester: Number(row[2]),
      credits: Number(row[3]),
      requirement: prefix + (elective ? '选修' : '必修'),
    });
  }
  return rows;
}

// ---------------------------------------------------------------- Markdown

const absolute = (href: string) => (href.startsWith('/') ? SITE_ORIGIN + href : href);
const isAsset = (href: string) => /\.(?!html$|md$)[a-z0-9]{2,5}$/i.test(href.split(/[?#]/, 1)[0]);
const attr = (tag: string, name: string) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
const cell = (value: unknown) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
const linkText = (value: string) => value.replace(/([[\]])/g, '\\$1');

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const superscripts: Record<string, string> = Object.fromEntries(
  [...'0123456789n+-'].map((char, index) => [char, [...'⁰¹²³⁴⁵⁶⁷⁸⁹ⁿ⁺⁻'][index]]),
);
export function mathToText(tex: string) {
  return tex
    .replace(/\\(?:mathrm|text|mathbf|operatorname)\{([^{}]*)\}/g, '$1')
    .replace(/_\{([^{}]*)\}/g, '($1)')
    .replace(/\^\{([^{}]*)\}|\^(\w)/g, (all, group?: string, one?: string) => {
      const chars = [...(group ?? one ?? '')];
      return chars.every((char) => superscripts[char])
        ? chars.map((char) => superscripts[char]).join('')
        : `^(${chars.join('')})`;
    })
    .replace(/\s*\\sim\s*/g, '～')
    .replace(/\\cdot/g, '·')
    .replace(/\\times/g, '×')
    .replace(/\\leq?(?![a-z])/g, '≤')
    .replace(/\\geq?(?![a-z])/g, '≥')
    .replace(/\\neq?(?![a-z])/g, '≠')
    .replace(/\\lt(?![a-z])/g, ' < ')
    .replace(/\\gt(?![a-z])/g, ' > ')
    .replace(/\\([a-z]+)/gi, '$1')
    .replace(/\\([%$&#_{}])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

type Components = {
  EventDetails(): string;
  EventCenter(): string;
  MaterialResourceList(course: string): string;
  MaterialIndex(): string;
  ElectiveCourseTable(): string;
};

const containerTitles: Record<string, string> = {
  info: '说明',
  tip: '提示',
  warning: '注意',
  danger: '警告',
  details: '详情',
};

function convertContainers(source: string) {
  const out: string[] = [];
  const stack: { size: number; quote: boolean; drop: boolean }[] = [];
  for (const line of source.split('\n')) {
    const open = /^\s*(:{3,})\s*([A-Za-z][\w-]*)\s*(.*?)\s*$/.exec(line);
    const close = /^\s*(:{3,})\s*$/.exec(line);
    const prefix = () => '> '.repeat(stack.filter((item) => item.quote).length);
    const dropped = stack.some((item) => item.drop);
    if (open) {
      const [, marks, kind, title] = open;
      // Contributor-only instructions of the course pages are useless inside the app.
      const drop = kind === 'details' && title.startsWith('贡献');
      const before = prefix();
      const quote = /^(?:info|tip|warning|danger)$/.test(kind);
      stack.push({ size: marks.length, quote, drop });
      // An unknown container such as code-group only loses its fence.
      if (dropped || drop || (!containerTitles[kind] && !title)) continue;
      out.push(
        before.trimEnd(),
        `${prefix()}**${title || containerTitles[kind]}**`,
        prefix().trimEnd(),
      );
    } else if (close) {
      if (stack.at(-1)?.size === close[1].length) stack.pop();
      if (!dropped) out.push(prefix().trimEnd());
    } else if (!dropped) {
      out.push((prefix() + line).trimEnd());
    }
  }
  return out.join('\n');
}

export function toCleanMarkdown(
  body: string,
  components: Components,
  included: (pagePath: string) => boolean = () => true,
  page = '/',
) {
  const kept: string[] = [];
  const keep = (value: string) => `\u0000${kept.push(value) - 1}\u0000`;
  let text = body.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');

  // 1. Protect code. Nothing below may rewrite it.
  const visible: string[] = [];
  let block: string[] = [];
  let lead = '';
  const flush = () => {
    if (block.length) visible.push(lead + keep(block.join('\n')));
    block = [];
  };
  for (const { line, code, first } of scanFences(text)) {
    if (first || !code) flush();
    if (!code) visible.push(line);
    else if (first) {
      lead = /^(?:[ \t]*>)*[ \t]*/.exec(line)![0];
      block.push(line.slice(lead.length));
    } else block.push(line.replace(/^(?:[ \t]*> ?)*/, ''));
  }
  flush();
  text = visible.join('\n');
  text = text.replace(/(?<!`)(`+)(?!`)([^\n]*?[^`\n])\1(?!`)/g, (all) => keep(all));

  // 2. Comments, metadata and the title (the reader draws both itself).
  text = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<ContentMeta\s*\/>/g, '');
  text = text.replace(/^#[ \t]+.*$/m, '').replace(/^(#{1,6}\s.*?)\s*\{#[\w-]+\}\s*$/gm, '$1');

  // 3. Components with generated content.
  text = text
    .replace(/<\/?AutoMergeTable\s*>/g, '')
    .replace(/<EventDetails\s*\/>/g, () => components.EventDetails())
    .replace(/<EventCenter\s*\/>/g, () => components.EventCenter())
    .replace(/<MaterialResourceList\s([^>]*)\/>/g, (_, tag: string) =>
      components.MaterialResourceList(attr(tag, 'course')),
    )
    .replace(/<MaterialIndex\s[^>]*\/>/g, () => components.MaterialIndex())
    .replace(/<ElectiveCourseTable\s*\/>/g, () => components.ElectiveCourseTable())
    .replace(/<ScsApp\s[^>]*\/>/g, '')
    .replace(
      /<PackingList\s+:items="\{([^"]*)\}"\s*>([\s\S]*?)<\/PackingList>/g,
      (_, items: string, label: string) =>
        [
          `**${label.trim()}**`,
          '',
          ...[...items.matchAll(/'([^']+)':\s*(\d+)/g)].map(
            ([, name, count]) => `- ${name} × ${count}`,
          ),
        ].join('\n'),
    )
    .replace(
      /<PdfReader\s([^>]*)\/>/g,
      (_, tag: string) =>
        `- [${linkText(attr(tag, 'title'))}（PDF，${attr(tag, ':pages')} 页）](${attr(tag, 'src')})`,
    )
    .replace(
      /<ClientOnly>[\s\S]*?<XingshuCampusMap\s*\/>[\s\S]*?<\/ClientOnly>/g,
      '> 三维地图需要在网页中打开：[行署校区三维地图](scswiki-web:/start/xingshu-campus-map)',
    );

  // 4. Raw HTML patterns. Each block becomes flush-left Markdown.
  const inline = (html: string) =>
    html
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  text = text
    .replace(
      /[ \t]*<a class="teacher-(?:card|overview-card)[^"]*" href="([^"]*)">([\s\S]*?)<\/a>|[ \t]*<div class="teacher-overview-card">([\s\S]*?)<\/div>/g,
      (_, href: string | undefined, link: string | undefined, block?: string) => {
        const html = link ?? block ?? '';
        const kicker = inline(
          /<span class="teacher-card-kicker">([\s\S]*?)<\/span>/.exec(html)?.[1] ?? '',
        );
        const name = inline(/<strong>([\s\S]*?)<\/strong>/.exec(html)?.[1] ?? '');
        const note = inline(/<\/strong>([\s\S]*)$/.exec(html)?.[1] ?? '');
        const detail = [/^\d*$/.test(kicker) ? '' : kicker, note].filter(Boolean).join(' · ');
        return `- ${href ? `[**${name}**](${href})` : `**${name}**`}${detail ? `：${detail}` : ''}`;
      },
    )
    .replace(
      /[ \t]*<div class="program-summary-card">\s*<strong>([\s\S]*?)<\/strong>\s*<span>([\s\S]*?)<\/span>\s*<\/div>/g,
      (_, value: string, label: string) => `- ${inline(label)}：${inline(value)}`,
    )
    .replace(
      /[ \t]*<div class="(?:c-)?textbook-metadata__item">\s*<span>([\s\S]*?)<\/span>\s*<strong>([\s\S]*?)<\/strong>\s*<\/div>/g,
      (_, label: string, value: string) => `- ${inline(label)}：${inline(value)}`,
    )
    .replace(
      /[ \t]*<div class="(?:c-)?textbook-profile__heading">\s*<strong>([\s\S]*?)<\/strong>\s*(?:<span>([\s\S]*?)<\/span>)?\s*<\/div>/g,
      (_, title: string, by?: string) => `\n**${inline(title)}**${by ? `\n\n${inline(by)}` : ''}\n`,
    )
    .replace(
      /[ \t]*<img\s([^>]*?)\/?>/g,
      (_, tag: string) => `\n![${linkText(attr(tag, 'alt'))}](${attr(tag, 'src')})\n`,
    )
    .replace(/[ \t]*<p>([\s\S]*?)<\/p>/g, (_, html: string) => `\n${inline(html)}\n`)
    .replace(
      /[ \t]*<summary>([\s\S]*?)<\/summary>/g,
      (_, html: string) => `\n**${inline(html)}**\n`,
    )
    .replace(
      /<a\s([^>]*)>([\s\S]*?)<\/a>/g,
      (_, tag: string, html: string) => `[${inline(html)}](${attr(tag, 'href')})`,
    )
    .replace(/<br\s*\/?>/g, ' ');
  // 5. Generic fallback: an unknown tag disappears, its text stays. The indentation of an
  // HTML line goes too, or Markdown would read the text as a code block.
  text = text
    .replace(/^[ \t]+(?=<\/?[A-Za-z])/gm, '')
    .replace(/^[ \t]*<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>[ \t]*$/gm, '')
    .replace(/<\/?[A-Za-z][\w-]*(?:\s[^<>]*)?\/?>/g, '');

  text = convertContainers(text);

  // 6. Formulas, only where KaTeX would also see one.
  text = text
    .replace(
      /^([ \t]*)\$\$\s*\n([\s\S]*?)\n[ \t]*\$\$[ \t]*$/gm,
      (_, indent: string, tex: string) => `${indent}**${mathToText(tex)}**`,
    )
    .replace(/(?<![\\$])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\d$])/g, (_, tex: string) =>
      mathToText(tex),
    );

  // 7. Links.
  text = text.replace(
    /(!?)\[((?:\\.|[^\]\\])*)\]\(([^()\s]+)((?:\s+"[^"]*")?)\)/g,
    (_, image: string, label: string, href: string) =>
      `${image}[${label}](${resolveHref(href, Boolean(image), included, page)})`,
  );

  // 8. Prettier pads table cells; the padding is a sixth of the bundle.
  text = text.replace(/^[ >]*\|.*\|[ ]*$/gm, (row) =>
    row.replace(/ {2,}/g, ' ').replace(/-{4,}/g, '---'),
  );

  // 9. Restore code, normalize blank lines. Every line of a quoted code block needs the marker.
  text = text
    .split('\n')
    .map((line) => {
      const quote = /^(?:[ \t]*> ?)*/.exec(line)![0];
      return line.replace(/\u0000(\d+)\u0000/g, (_, index: string) =>
        kept[Number(index)].replaceAll('\n', '\n' + quote),
      );
    })
    .join('\n');
  return collapseBlankLines(text).trim() + '\n';
}

/** Marks the lines of fenced code, also inside quotes. A closing fence may be longer. */
export function scanFences(text: string) {
  let open = '';
  return text.split('\n').map((line) => {
    const bare = line.replace(/^(?:[ \t]*>)*[ \t]*/, '');
    if (!open) {
      open = /^(`{3,})[^`]*$|^(~{3,})/.exec(bare)?.slice(1).find(Boolean) ?? '';
      return { line, code: Boolean(open), first: Boolean(open) };
    }
    const mark = bare.trimEnd();
    if (mark.length >= open.length && mark === open[0].repeat(mark.length)) open = '';
    return { line, code: true, first: false };
  });
}

function collapseBlankLines(text: string) {
  const out: string[] = [];
  for (const { line, code } of scanFences(text)) {
    if (!code && !line.trim() && out.length && !out[out.length - 1]) continue;
    out.push(code ? line : line.trimEnd());
  }
  return out.join('\n');
}

export function resolveHref(
  href: string,
  image = false,
  included: (pagePath: string) => boolean = () => true,
  page = '/',
) {
  if (/^(?:https?:|mailto:|scswiki-web:|#)/i.test(href)) return href;
  let url: URL;
  try {
    url = new URL(href, SITE_ORIGIN + page);
  } catch {
    return href; // the app ignores what it cannot parse
  }
  if (url.origin !== SITE_ORIGIN) return href;
  if (image || isAsset(url.pathname)) return url.href;
  const clean = decodePath(url.pathname)
    .replace(/\.(?:md|html)$/, '')
    .replace(/(^|\/)index$/, '$1');
  const hash = /#.*$/.exec(href)?.[0] ?? '';
  // Anything the app does not hold opens on the site.
  return included(clean) ? clean + hash : SITE_ORIGIN + encodeURI(clean) + url.search + hash;
}

function decodePath(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------- text and headings

const plain = new MarkdownIt({ html: false, linkify: false });
type Token = ReturnType<typeof plain.parse>[number];
const inlineText = (token: Token) =>
  (token.children ?? [])
    .map((child) =>
      child.type === 'text' || child.type === 'code_inline'
        ? child.content
        : child.type === 'softbreak' || child.type === 'hardbreak'
          ? ' '
          : '',
    )
    .join('');

export function toSearchText(cleanMarkdown: string) {
  return plain
    .parse(cleanMarkdown, {})
    .map((token) =>
      token.type === 'inline'
        ? inlineText(token)
        : /^(?:fence|code_block)$/.test(token.type)
          ? token.content
          : '',
    )
    .filter(Boolean)
    .join(' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

type Renderer = Awaited<ReturnType<typeof createMarkdownRenderer>>;
function siteHeadings(renderer: Renderer, body: string) {
  const tokens = renderer.parse(body, { path: '', relativePath: '', cleanUrls: true });
  return tokens.flatMap((token, index) =>
    token.type === 'heading_open'
      ? [
          {
            level: Number(token.tag[1]),
            text: normalizeHeading(inlineText(tokens[index + 1])),
            anchor: token.attrGet('id') ?? '',
          },
        ]
      : [],
  );
}
const normalizeHeading = (text: string) => text.replace(/[\u200b\s]+/g, ' ').trim();

// headings[i] is the i-th heading of cleanMarkdown, so the app can pair them by order.
function pairHeadings(cleanMarkdown: string, original: MobileHeading[]) {
  const tokens = plain.parse(cleanMarkdown, {});
  const lines = cleanMarkdown.split('\n');
  let cursor = 0;
  return tokens.flatMap((token, index): MobileHeading[] => {
    // The app splits at lines that start with '#'. Quoted and underlined headings do not count.
    if (
      token.type !== 'heading_open' ||
      token.level ||
      !/^#{1,6}(?:\s|$)/.test(lines[token.map![0]])
    )
      return [];
    const level = Number(token.tag[1]);
    const text = normalizeHeading(inlineText(tokens[index + 1]));
    const found = original.findIndex(
      (item, at) => at >= cursor && item.level === level && item.text === text,
    );
    if (found >= 0) cursor = found + 1;
    return [{ level, text, anchor: found >= 0 ? original[found].anchor : '' }];
  });
}

// ---------------------------------------------------------------- catalogue

export function categoryOf(pagePath: string): MobileCategory {
  const section = [...siteSections, aboutSection].find((item) =>
    new RegExp(item.activeMatch).test(pagePath),
  );
  return (section?.title ?? '关于本站') as MobileCategory;
}

export const materialId = (url: string) =>
  createHash('sha256').update(url).digest('hex').slice(0, 16);

function buildCourses(rows: Plans, sizes: Record<string, number>): MobileCourse[] {
  return Object.entries(courseMaterials as Record<string, CourseMaterials>).map(([id, course]) => {
    // A future course must not break the site build: it is published as an untagged extension.
    const rule: CourseRule = courseRules[id] ?? {
      names: [],
      kind: 'extension',
      aliases: [],
      goals: ['exam'],
    };
    const own = rows.rows.filter((row) => rule.names.includes(row.courseName));
    const common = rows.common.filter((row) => rule.names.includes(row.courseName));
    const curriculum = [...own, ...common].sort(
      (a, b) =>
        majorIds.indexOf(a.major) - majorIds.indexOf(b.major) ||
        a.semester - b.semester ||
        byText(a.courseName, b.courseName),
    );
    return {
      id,
      path: '/materials/' + id,
      title: course.title,
      aliases: rule.aliases,
      kind: rule.kind,
      majorTags: ordered(
        majorIds,
        curriculum.map((row) => row.major),
      ),
      gradeTags:
        id === 'postgraduate-408'
          ? ['grade3', 'grade4']
          : ordered(
              gradeIds,
              curriculum.map((row) => gradeOf(row.semester)),
            ),
      goalTags: rule.goals,
      curriculum,
      materials: course.categories.flatMap((group) =>
        group.resources.flatMap((resource) =>
          resource.files.map((file) => {
            const url = absolute(file.href);
            return {
              id: materialId(url),
              title: file.title,
              group: group.title,
              resource: resource.title,
              role: file.role ?? '',
              status: resource.status,
              format: file.format,
              url,
              sizeBytes: file.size ?? sizes[file.href] ?? sizes[decodeURI(file.href)] ?? 0,
              sha256: file.sha256 ?? null,
              inApp: /\.pdf$/i.test(new URL(url).pathname),
            };
          }),
        ),
      ),
    };
  });
}

function materialList(course: MobileCourse | undefined) {
  if (!course || !course.materials.length) return '暂无可下载的资料。';
  const groups = [...new Set(course.materials.map((item) => item.group))];
  return groups
    .flatMap((group) => [
      `### ${group}`,
      '',
      ...course.materials
        .filter((item) => item.group === group)
        .map((item) => {
          const label =
            item.resource === item.title ? item.title : `${item.resource} · ${item.title}`;
          const info = [item.format, item.sizeBytes ? formatSize(item.sizeBytes) : '', item.status]
            .filter(Boolean)
            .join(' · ');
          return `- [${linkText(label)}](${item.url})（${info}）`;
        }),
      '',
    ])
    .join('\n');
}

function electiveTable() {
  const rows = electives.courses.map((item) =>
    [item.name, item.credits, item.type, item.campus || '未填写', item.platform, item.teacher]
      .map(cell)
      .join(' | '),
  );
  return [
    `${electives.term}开课 ${electives.courses.length} 门，来源：[${linkText(electives.sourceName)}](${electives.sourceUrl})。${electives.dataNotice}`,
    '',
    '| 课程 | 学分 | 类型 | 校区 | 平台 | 教师 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((row) => `| ${row} |`),
  ].join('\n');
}

function eventDetails(event: EventInfo | undefined) {
  if (!event) return '';
  return [
    ['参与形式', event.overview?.format ?? event.kind],
    ['主要内容', event.overview?.focus ?? event.tags.join('、')],
    ['建议基础', event.overview?.preparation ?? '按所选方向准备'],
    ['学习成果', event.overview?.deliverable ?? '参与记录与复盘'],
    ['时间安排', event.schedule],
    ['核对日期', event.checked],
    [
      '官方网站',
      event.officialUrl ? `[${new URL(event.officialUrl).host}](${event.officialUrl})` : '待核验',
    ],
  ]
    .map(([label, value]) => `- **${label}**：${value}`)
    .join('\n');
}

const pagePathOf = (file: string) =>
  '/' + file.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');

export async function buildMobileBundle(docsDir: string): Promise<MobileBundle> {
  const root = path.resolve(docsDir);
  const files = (await fg('**/*.md', { cwd: root, ignore: ['.vitepress/**', 'public/**'] })).sort(
    byText,
  );
  const pages = await Promise.all(
    files.map(async (file) => {
      const { data, content } = matter(await readFile(path.join(root, file), 'utf8'));
      return { file, pagePath: pagePathOf(file), data: data as Record<string, unknown>, content };
    }),
  );
  const planRows = plans.map(({ file, major }) => ({
    major,
    rows: parsePlan(pages.find((page) => page.file === file)?.content ?? ''),
  }));
  // ai and net have no published plan: they get the courses that all three plans share,
  // at the earliest semester of any plan, and the app labels them as shared.
  const commonNames = Object.values(courseRules)
    .map((rule) => rule.names)
    .concat(Object.values(studyNames))
    .filter(
      (names) =>
        names.length &&
        planRows.every(({ rows }) => rows.some((row) => names.includes(row.courseName))),
    )
    .flat();
  const earliest = new Map<string, Omit<PlanRow, 'major'>>();
  for (const row of planRows.flatMap(({ rows }) => rows)) {
    if (!commonNames.includes(row.courseName)) continue;
    const known = earliest.get(row.courseName);
    if (!known || row.semester < known.semester) earliest.set(row.courseName, row);
  }
  const rows: Plans = {
    rows: planRows.flatMap(({ major, rows: items }) =>
      major ? items.map((row) => ({ major, ...row })) : [],
    ),
    common: (['ai', 'net'] as const).flatMap((major) =>
      [...earliest.values()].map((row) => ({ major, ...row })),
    ),
  };

  const courses = buildCourses(rows, await materialSizes.load([]));
  const events: MobileEvent[] = pages
    .filter((page) => page.data.event && /^events\/[^/]+\.md$/.test(page.file))
    .map((page) => {
      const event = eventSchema.parse(page.data.event);
      const goals = new Set(eventGoalsByTopic[event.topic ?? ''] ?? []);
      if (
        /^\/events\/(?:innovation|challenge-business|challenge-science|cumcm|computer-design)$/.test(
          page.pagePath,
        )
      )
        goals.add('research');
      if (event.kind === '开源活动') goals.add('career');
      return {
        id: page.pagePath.slice('/events/'.length),
        path: page.pagePath,
        title: String(page.data.title ?? ''),
        description: String(page.data.description ?? ''),
        goals: ordered(goalIds, goals),
        ...event,
      };
    })
    .sort((a, b) => a.order - b.order || byText(a.id, b.id));

  const renderer = await createMarkdownRenderer(root, { highlight: (code) => code }, '/');
  const listed = pages.filter(
    ({ file, pagePath, data }) =>
      (file === 'events/index.md' || shouldIncludePageSource(file, data)) &&
      !data.scsPrivate &&
      !isPrivatePageUrl(pagePath) &&
      !/^\/(?:contribute|leaderboard)\//.test(pagePath),
  );
  const paths = new Set(listed.map(({ pagePath }) => pagePath));
  const articles: MobileArticle[] = [];
  for (const { pagePath, data, content } of listed) {
    const course = courses.find((item) => item.path === pagePath);
    const event = events.find((item) => item.path === pagePath);
    const cleanMarkdown = toCleanMarkdown(
      content,
      {
        EventDetails: () => eventDetails(event),
        EventCenter: () =>
          events
            .map(
              (item) =>
                `- [${linkText(item.title)}](${item.path})：${item.kind} · ${item.schedule}`,
            )
            .join('\n'),
        MaterialResourceList: (id) => materialList(courses.find((item) => item.id === id)),
        MaterialIndex: () =>
          courses
            .map((item) => `- [${item.title}](${item.path})：${item.materials.length} 份资料`)
            .join('\n'),
        ElectiveCourseTable: electiveTable,
      },
      (target) => paths.has(target),
      pagePath,
    );
    const tags = {
      majors: new Set<MajorId>(),
      grades: new Set<GradeId>(),
      goals: new Set<GoalId>(),
    };
    const add = (value: Partial<Tags>) => {
      value.majors?.forEach((item) => tags.majors.add(item));
      value.grades?.forEach((item) => tags.grades.add(item));
      value.goals?.forEach((item) => tags.goals.add(item));
    };
    for (const [pattern, value] of articleRules) if (pattern.test(pagePath)) add(value);
    if (course) add({ majors: course.majorTags, grades: course.gradeTags, goals: course.goalTags });
    if (event) add({ goals: event.goals });
    if (studyNames[pagePath]) {
      const taught = [...rows.rows, ...rows.common].filter((row) =>
        studyNames[pagePath].includes(row.courseName),
      );
      add({
        majors: taught.map((row) => row.major),
        grades: taught.map((row) => gradeOf(row.semester)),
      });
    }
    const title = String(data.title ?? '');
    const summary = String(data.description ?? '');
    articles.push({
      path: pagePath,
      title,
      category: categoryOf(pagePath),
      summary,
      cleanMarkdown,
      searchText: toSearchText(cleanMarkdown),
      headings: pairHeadings(cleanMarkdown, siteHeadings(renderer, content)),
      majors: ordered(majorIds, tags.majors),
      grades: ordered(gradeIds, tags.grades),
      goals: ordered(goalIds, tags.goals),
      contentType: String(data.content_type ?? ''),
      status: String(data.status ?? ''),
      placeholder:
        data.status === 'draft' ||
        /-template$/.test(pagePath) ||
        (data.status === 'needs-review' &&
          /占位|模板/.test(summary) &&
          cleanMarkdown.length < 1500),
      audience: Array.isArray(data.audience) ? data.audience.map(String) : [],
      sources: Array.isArray(data.sources)
        ? data.sources.map((item: { name?: unknown; url?: unknown }) => ({
            name: String(item?.name ?? ''),
            url: String(item?.url ?? ''),
          }))
        : [],
      courseId: course?.id ?? null,
      eventId: event?.id ?? null,
    });
  }
  return { schemaVersion: 1, majors, goalPins, articles, courses, events, quickLinks };
}

/** Content problems. They are reported, never fatal: a submitted page must not stop a deployment. */
export function findBundleProblems(bundle: MobileBundle): string[] {
  const problems: string[] = [];
  const anchors = new Map(
    bundle.articles.map((item) => [item.path, new Set(item.headings.map((h) => h.anchor))]),
  );
  for (const { path: page, cleanMarkdown, headings } of bundle.articles) {
    const lines = scanFences(cleanMarkdown).filter(({ code }) => !code);
    const text = lines
      .map(({ line }) => line)
      .join('\n')
      .replace(/(`+)[^\n]*?\1/g, '');
    if (lines.filter(({ line }) => /^#{1,6}(?:\s|$)/.test(line)).length !== headings.length)
      problems.push(`${page}: 标题数量与 headings 不一致`);
    for (const [found] of text.matchAll(
      /<\/?[A-Za-z][^>\n]*>|^[ \t>]*:::.*|\{#|\{\{|\$[^$\n]+\$|\u0000/gm,
    ))
      problems.push(`${page}: 残留语法 ${found.slice(0, 60)}`);
    if (plain.parse(cleanMarkdown, {}).some((token) => token.type === 'code_block'))
      problems.push(`${page}: 出现缩进代码块`);
    for (const [, href] of text.matchAll(/\]\(([^()\s]+)/g)) {
      if (!/^[/#]/.test(href)) continue;
      const [target, hash] = href.split('#');
      const known = anchors.get(target || page);
      if (!known || (hash && !known.has(hash))) problems.push(`${page}: 无法解析 ${href}`);
    }
  }
  return problems;
}

export function createManifest(
  bundle: MobileBundle,
  bytes: Buffer,
  gitCommit: string,
  now: Date,
): MobileManifest {
  return {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    gitCommit,
    bundleSha256: createHash('sha256').update(bytes).digest('hex'),
    bundleBytes: bytes.byteLength,
    counts: {
      articles: bundle.articles.length,
      courses: bundle.courses.length,
      materials: bundle.courses.reduce((sum, course) => sum + course.materials.length, 0),
      events: bundle.events.length,
    },
  };
}

async function render(docsDir: string) {
  const bundle = await buildMobileBundle(docsDir);
  const bytes = Buffer.from(JSON.stringify(bundle), 'utf8');
  return {
    bundle,
    bytes,
    manifest: createManifest(bundle, bytes, resolvePageSourcesCommit(docsDir), new Date()),
  };
}

export {
  MOBILE_APP_RELEASE_FILE,
  MOBILE_APP_RELEASE_MANIFEST,
  serializeMobileAppReleaseManifest,
  type MobileAppReleaseManifest,
};

export async function emitMobileBundle(docsDir: string, outDir: string): Promise<MobileManifest> {
  const { bundle, bytes, manifest } = await render(docsDir);
  for (const problem of findBundleProblems(bundle)) console.warn('[mobile-bundle] ' + problem);
  const target = path.join(path.resolve(outDir), MOBILE_BUNDLE_DIR);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'bundle.json'), bytes);
  await writeFile(path.join(target, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(path.join(target, MOBILE_APP_RELEASE_FILE), serializeMobileAppReleaseManifest());
  return manifest;
}

export function mobileBundleDevPlugin(docsDir: string): VitePlugin {
  return {
    name: 'scswiki-mobile-bundle-dev',
    configureServer(server: DevServerLike) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url ?? '').split(/[?#]/, 1)[0] ?? '';
        const base = server.config.base.replace(/\/+$/, '');
        const name = [base + MOBILE_BUNDLE_DIR, MOBILE_BUNDLE_DIR]
          .filter((prefix) => pathname.startsWith(prefix))
          .map((prefix) => pathname.slice(prefix.length))[0];
        if (
          (req.method !== 'GET' && req.method !== 'HEAD') ||
          (name !== 'manifest.json' && name !== 'bundle.json' && name !== MOBILE_APP_RELEASE_FILE)
        ) {
          next();
          return;
        }
        try {
          const body =
            name === MOBILE_APP_RELEASE_FILE
              ? serializeMobileAppReleaseManifest()
              : await render(docsDir).then(({ bytes, manifest }) =>
                  name === 'bundle.json' ? bytes : JSON.stringify(manifest, null, 2) + '\n',
                );
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('Access-Control-Allow-Origin', '*');
          res.end(req.method === 'HEAD' ? undefined : body);
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
