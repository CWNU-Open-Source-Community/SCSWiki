import { existsSync, readFileSync } from 'node:fs';
import { createMarkdownRenderer } from 'vitepress';
import { describe, expect, it } from 'vitest';
import { allSections } from '../../docs/.vitepress/theme/home/catalog';
import { guides } from '../../docs/.vitepress/theme/home/guide';
import { currentTerm, readTimetables } from '../../docs/.vitepress/theme/home/guide-data';
import { resolveInternalLink } from '../check-internal-links';

describe('section guides', () => {
  it('keeps each original destination reachable once, including the main article and map', () => {
    for (const section of allSections.filter(({ id }) => id !== 'courses')) {
      const guide = guides[section.id];
      expect(existsSync('docs/public/images/sections/' + section.id + '.webp')).toBe(true);
      const links = [
        guide.lead,
        guide.overview,
        guide.preview,
        ...guide.preview.links,
        ...guide.links,
        guide.map,
        guide.more,
        ...(guide.more?.links ?? []),
      ].flatMap((link) => (link ? [link.href] : []));
      expect(new Set(links).size, section.id).toEqual(links.length);
      for (const item of section.links) expect(links).toContain(item.href);
      for (const href of links.filter((item) => item.startsWith('/'))) {
        expect(resolveInternalLink('docs/index.md', href.split('#')[0]).ok, href).toBe(true);
      }
    }
  });

  it('uses the rendered VitePress heading IDs for chapter links', async () => {
    const md = await createMarkdownRenderer(process.cwd());
    for (const guide of Object.values(guides)) {
      const links = [
        ...guide.preview.links,
        ...guide.links,
        guide.more,
        ...(guide.more?.links ?? []),
      ];
      for (const link of links) {
        if (!link?.href.includes('#')) continue;
        const [pathname, id] = link.href.split('#');
        const result = resolveInternalLink('docs/index.md', pathname);
        const article = readFileSync(result.expectedPath, 'utf8');
        const headings = article.match(/^#{1,3} .+$/gm) ?? [];
        expect(md.render(headings.join('\n')), link.href).toContain('id="' + id + '"');
      }
    }
  });
});

describe('campus timetable', () => {
  const source = readFileSync('docs/start/sh.md', 'utf8');
  const tables = readTimetables(source);
  it('summarizes lessons from the article, excluding bells, lunch and gate times', () => {
    for (const table of tables) {
      expect(table.periods.map(({ first, last }) => [first, last])).toEqual([
        [1, 5],
        [6, 9],
        [10, 12],
      ]);
      for (const row of table.periods) {
        expect([row.start, row.end]).toEqual([
          expect.stringMatching(/^\d\d:\d\d$/),
          expect.stringMatching(/^\d\d:\d\d$/),
        ]);
      }
    }
    expect(
      readTimetables(source.replace('15:00 — 15:40', '15:05 — 15:45'))[0].periods[1].start,
    ).toBe('15:05');
    expect(tables[1].periods[1].start).toBe('14:30');
  });
  it.each([
    ['2026-04-30T15:59:59Z', '冬季'],
    ['2026-04-30T16:00:00Z', '夏季'],
    ['2026-09-30T15:59:59Z', '夏季'],
    ['2026-09-30T16:00:00Z', '冬季'],
  ])('picks campus time at %s', (iso, season) => {
    expect(currentTerm(tables, new Date(iso)).season).toBe(season);
  });
});
