import { resolveQuickCode } from '@scswiki/shared/quick-codes';
import { courseMaterials, type CourseMaterials } from '../../materials';
import { aboutSection, sectionHref, siteSections, type SiteLink } from '../../site-map';

export type Entry = SiteLink & { note?: string; format?: string; isQuickCode?: boolean };

const aliases: Record<string, string[]> = {
  'advanced-math': ['高数'],
  'linear-algebra': ['线代'],
  'computer-network': ['计网', '计算机网络'],
  'computer-organization': ['计组'],
  'computer-os': ['操作系统', 'OS'],
  'discrete-mathematics': ['离散'],
  'database-theory': ['数据库'],
  physics: ['大物'],
  'probability-and-statistics': ['概率论', '概率统计'],
  c: ['C语言', 'C程序设计', 'C'],
  'web-frontend': ['前端'],
  'military-theory': ['军理'],
  xjp: ['习思想'],
  'postgraduate-408': ['408', '考研408', '统考408', '计算机统考', '计算机学科专业基础'],
};

const textbooks: Record<string, string> = {
  c: '/study/c#教材信息',
  'advanced-math': '/study/advanced-mathematics#上册',
  'linear-algebra': '/study/linear-algebra#教材信息',
  'web-frontend': '/study/web-frontend#教材信息',
};

export type CourseId = keyof typeof courseMaterials;

function courseEntry(id: CourseId) {
  const course: CourseMaterials = courseMaterials[id];
  const groups = course.categories
    .map((category) => ({
      title: category.title,
      files: category.resources.flatMap((resource) =>
        resource.files.map((file) => ({
          title: file.title,
          href: file.href,
          format: file.format,
          keywords: [category.title, resource.title, file.role].join(' '),
        })),
      ),
    }))
    .filter((group) => group.files.length);
  return {
    id,
    title: course.title,
    href: sectionHref('courses', id),
    aliases: [course.title, ...(aliases[id] ?? [])],
    note: groups.map((group) => group.title).join(' · '),
    groups,
    textbook: textbooks[id],
    overview: '/materials/' + id,
  };
}

const featured = [
  'advanced-math',
  'c',
  'computer-network',
  'linear-algebra',
  'computer-organization',
];
const rank = (id: string) => (featured.includes(id) ? featured.indexOf(id) : featured.length);
export const courses = (Object.keys(courseMaterials) as CourseId[])
  .map(courseEntry)
  .sort((a, b) => rank(a.id) - rank(b.id));

export type Course = (typeof courses)[number];

export function filterCourses(query: string, group: string) {
  const term = normalize(query);
  return courses.filter(
    (course) =>
      (!group || course.groups.some((category) => category.title === group)) &&
      course.aliases.some((name) => normalize(name).includes(term)),
  );
}

export const allSections = [...siteSections, aboutSection];
const guides = allSections.flatMap((section) => [
  { title: section.title, href: sectionHref(section.id) },
  ...section.links,
]);

function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s·_-]/g, '');
}

function matches(entry: Entry, query: string) {
  return (
    normalize(entry.title).includes(query) ||
    entry.keywords?.split(' ').some((word) => normalize(word).includes(query))
  );
}

// Match course abbreviations independently of the file name, e.g. 计网题库.
export function searchCatalog(input: string): Entry[] {
  const quick = resolveQuickCode(input);
  if (quick) {
    const prefixLabel = quick.code.startsWith('M-')
      ? '资料口令'
      : quick.code.startsWith('E-')
        ? '活动口令'
        : '站内口令';
    return [
      {
        title: quick.title,
        href: quick.path,
        note: `${prefixLabel} #${quick.code}`,
        isQuickCode: true,
      },
    ];
  }
  const query = normalize(input);
  if (!query) return [];
  const hits: Entry[] = guides.filter((entry) => matches(entry, query));
  for (const course of courses) {
    const prefix = course.aliases.map(normalize).find((name) => query.startsWith(name));
    const term = query.slice(prefix?.length ?? 0);
    if (
      course.aliases.some((name) => normalize(name).includes(query)) ||
      (prefix && term === '资料')
    ) {
      hits.push(course);
      continue;
    }
    if (!term) continue;
    if (course.textbook && prefix && term === '教材')
      hits.push({ title: course.title + '教材', href: course.textbook });
    for (const group of course.groups) {
      for (const file of group.files) {
        if (matches(file, term)) hits.push({ ...file, note: course.title + ' · ' + group.title });
      }
    }
  }
  return hits;
}
