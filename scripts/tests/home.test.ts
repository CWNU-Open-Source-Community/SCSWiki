import { describe, expect, it } from 'vitest';
import { courseMaterials } from '../../docs/.vitepress/materials';
import { nav } from '../../docs/.vitepress/nav';
import { shortcuts, siteSections } from '../../docs/.vitepress/site-map';
import {
  allSections,
  courses,
  filterCourses,
  searchCatalog,
} from '../../docs/.vitepress/theme/home/catalog';
import { covers } from '../../docs/.vitepress/theme/home/covers';
import { resolveInternalLink } from '../check-internal-links';

describe('home navigation', () => {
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
      '#' + item.id,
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
    expect(filterCourses('高数', '实验资料')).toEqual([]);
    expect(filterCourses('线代', '知识点笔记')).toEqual([]);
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
    ['高数', '#courses/advanced-math'],
    ['Ｃ 语言实训', '/materials/c/programming-practicum-1-task-book-2026.pdf'],
    ['行署地图', '/start/xingshu-campus-map'],
    ['保研', '/services/postgraduate'],
    ['通识选课', '/course/xk#elective-course-title'],
    ['计组', '#courses/computer-organization'],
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
