import { describe, expect, it } from 'vitest';
import { courseMaterials } from '../../docs/.vitepress/materials';
import { nav } from '../../docs/.vitepress/nav';
import { sectionHref, shortcuts, siteSections } from '../../docs/.vitepress/site-map';
import {
  allSections,
  courses,
  filterCourses,
  searchCatalog,
  type Course,
} from '../../docs/.vitepress/theme/home/catalog';
import { covers } from '../../docs/.vitepress/theme/home/covers';
import { guidePages, legacyGuideHref } from '../../docs/.vitepress/theme/home/routes';
import { resolveInternalLink } from '../check-internal-links';

describe('home navigation', () => {
  it('gives each section and book its own static URL and accepts its former bookmark', () => {
    const urls = [
      ...allSections.map(({ id }) => sectionHref(id)),
      ...courses.map(({ id }) => sectionHref('courses', id)),
    ];
    expect(new Set(urls).size).toEqual(urls.length);
    expect(guidePages.map(({ section }) => '/guide/' + section).sort()).toEqual(urls.sort());
    for (const { section, sectionId, courseId } of guidePages) {
      const href = sectionHref(sectionId, courseId);
      expect(href).not.toContain('#');
      expect(legacyGuideHref('#' + section)).toBe(href);
      expect(resolveInternalLink('docs/index.md', href).ok, href).toBe(true);
    }
    expect(resolveInternalLink('docs/index.md', '/guide/courses/invalid').ok).toBe(false);
    for (const hash of ['', '#', '#学校统一卧具', '#courses/unlisted', '#//example.org']) {
      expect(legacyGuideHref(hash)).toBeUndefined();
    }
  });

  it('assigns each guide to just one active section', () => {
    for (const section of allSections) {
      for (const link of section.links) {
        const path = link.href.split('#')[0];
        expect(resolveInternalLink('docs/index.md', path).ok, path).toBe(true);
        expect(
          nav
            .filter(
              (item) =>
                new RegExp(item.activeMatch).test(path) ||
                item.items.some((child) => new RegExp(child.link).test(path)),
            )
            .map((item) => item.text),
          path,
        ).toEqual([section.title]);
      }
    }
  });
  it('routes every shortcut to a section or one of its guides', () => {
    const targets = siteSections.flatMap((item) => [
      sectionHref(item.id),
      ...item.links.map((link) => link.href),
    ]);
    for (const shortcut of shortcuts) expect(targets).toContain(shortcut.href);
  });
  it('keeps every published file in a non-empty group with a course details page', () => {
    const files = Object.values(courseMaterials).flatMap((course) =>
      course.categories.flatMap((group) =>
        group.resources.flatMap((resource) => resource.files.map((file) => file.href)),
      ),
    );
    const groups = courses.flatMap((course) => course.groups);
    expect(groups.every((group) => group.files.length > 0)).toBe(true);
    expect(groups.flatMap((group) => group.files.map((file) => file.href)).sort()).toEqual(
      files.sort(),
    );
    for (const course of courses) {
      expect(resolveInternalLink('docs/index.md', course.overview).ok, course.overview).toBe(true);
      if (course.textbook)
        expect(resolveInternalLink('docs/index.md', course.textbook).ok, course.textbook).toBe(
          true,
        );
    }
  });
});

describe('course shelf', () => {
  it('matches aliases and Unicode variants within the selected category', () => {
    expect(filterCourses(' Ｃ 语言 ', '实验资料').map((course) => course.id)).toEqual(['c']);
    expect(filterCourses('高 数', '试题资料').map((course) => course.id)).toEqual([
      'advanced-math',
    ]);
    // Community entries can fill an empty category, so check the filter instead of the current data.
    for (const [alias, id, title] of [
      ['高数', 'advanced-math', '实验资料'],
      ['线代', 'linear-algebra', '知识点笔记'],
      ['Java 实训', 'programming-practicum-ii', '实验资料'],
    ]) {
      const hasGroup = (course: Course) => course.groups.some((group) => group.title === title);
      const all = filterCourses(alias, '');
      expect(all.map((course) => course.id)).toContain(id);
      expect(filterCourses(alias, title).every(hasGroup)).toBe(true);
      expect(filterCourses(alias, title)).toEqual(all.filter(hasGroup));
    }
    expect(filterCourses('  ', '')).toEqual(courses);
  });
  it('has cover art and consistent categories for every course', () => {
    expect(Object.keys(covers).sort()).toEqual(Object.keys(courseMaterials).sort());
    for (const course of courses) {
      expect(covers[course.id][0]).toBeTruthy();
      for (const group of course.groups) {
        expect(filterCourses('', group.title)).toContain(course);
        expect(['知识点笔记', '实验资料', '试题资料']).toContain(group.title);
      }
    }
  });
});

describe('home search', () => {
  it.each([
    ['计网题库', '/materials/computer-network/question-bank.pdf'],
    ['高数', '/guide/courses/advanced-math'],
    ['形势与政策第二学期', '/materials/situation-and-policy/exam-2026-spring-cohort-2025-a.pdf'],
    ['Ｃ 语言实训', '/materials/c/programming-practicum-1-task-book-2026.pdf'],
    ['程序设计技能实训II', '/guide/courses/programming-practicum-ii'],
    ['程序设计技能实训2', '/guide/courses/programming-practicum-ii'],
    ['Java Swing', '/guide/courses/programming-practicum-ii'],
    ['Java Web', '/guide/courses/javaweb'],
    ['#M-PP2', '/materials/programming-practicum-ii'],
    ['行署地图', '/start/xingshu-campus-map'],
    ['保研', '/services/postgraduate'],
    ['通识选课', '/course/xk#elective-course-title'],
    ['计组', '/guide/courses/computer-organization'],
    ['军理', '/guide/courses/military-theory'],
    ['军事理论第一学期', '/materials/military-theory/exam-2025-autumn-cohort-2025-a.pdf'],
    ['408', '/guide/courses/postgraduate-408'],
  ])('finds %s directly', (query, href) => {
    expect(searchCatalog(query)[0]?.href).toBe(href);
  });
  it('distinguishes previews and downloads in file search results', () => {
    expect(searchCatalog('计网题库')[0]).toMatchObject({ format: 'PDF' });
    const file = courses
      .flatMap((course) => course.groups)
      .flatMap((group) => group.files)
      .find((item) => item.format === 'ZIP')!;
    expect(searchCatalog(file.title)).toContainEqual(
      expect.objectContaining({ href: file.href, format: 'ZIP' }),
    );
  });
  it('does not list every file for whitespace or an unknown query', () => {
    expect(searchCatalog('  ')).toEqual([]);
    expect(searchCatalog('没有这个课程名称')).toEqual([]);
  });
});
