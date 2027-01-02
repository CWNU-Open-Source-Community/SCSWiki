import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';
import { courseMaterials } from '../../../docs/.vitepress/materials';
import { docFileOf } from '../src/contracts/submissions';
import registry from '../src/data/quick-codes.json';
import { toQqSafeText } from '../src/qq-safe';
import { quickCodeOf, resolveQuickCode } from '../src/quick-codes';
import { appPages } from './fixtures/contract-surface.json';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const frontMatterOf = (path: string) =>
  matter(readFileSync(root + docFileOf(path), 'utf8')).data as Record<string, unknown>;
const appPaths = new Set(appPages.map((page) => page.path));

// Fixed by F2.5; printed codes must never change.
const courseCodes = {
  'computer-organization': 'M-CO',
  'computer-network': 'M-CN',
  'database-theory': 'M-DB',
  'discrete-mathematics': 'M-DM',
  'computer-os': 'M-OS',
  'advanced-math': 'M-MATH',
  c: 'M-C',
  software: 'M-SPM',
  physics: 'M-PHY',
  'linear-algebra': 'M-LA',
  'web-frontend': 'M-WEB',
  javaweb: 'M-JAVAWEB',
  'programming-practicum-ii': 'M-PP2',
  microcontroller: 'M-MCU',
  xjp: 'M-XJP',
  'situation-and-policy': 'M-POLICY',
  'military-theory': 'M-MIL',
  'algorithm-design': 'M-ALGO',
  'probability-and-statistics': 'M-PROB',
  'postgraduate-408': 'M-408',
};

describe('registry', () => {
  it('has unique codes and paths, well formed', () => {
    expect(new Set(registry.map(({ code }) => code)).size).toBe(registry.length);
    expect(new Set(registry.map(({ path }) => path)).size).toBe(registry.length);
    for (const entry of registry) {
      expect(Object.keys(entry)).toEqual(['code', 'path', 'title', 'breadcrumb']);
      expect(entry.code).toMatch(/^[MEP]-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
    }
  });

  it('covers every course with its fixed code', () => {
    expect(Object.keys(courseCodes).sort()).toEqual(Object.keys(courseMaterials).sort());
    const courses = registry.filter(({ code }) => code.startsWith('M-'));
    expect(Object.fromEntries(courses.map(({ path, code }) => [path, code]))).toEqual(
      Object.fromEntries(
        Object.entries(courseCodes).map(([key, code]) => [`/materials/${key}`, code]),
      ),
    );
    for (const [key, { title }] of Object.entries(courseMaterials))
      expect(quickCodeOf(`/materials/${key}`)?.title).toBe(title);
  });

  it('covers every event page', () => {
    const slugs = readdirSync(`${root}docs/events`)
      .filter((file) => file.endsWith('.md'))
      .map((file) => file.slice(0, -3))
      .filter((slug) => slug !== 'index' && frontMatterOf(`/events/${slug}`).event);
    expect(slugs.length).toBeGreaterThan(0);
    const events = registry.filter(({ code }) => code.startsWith('E-'));
    expect(events.map(({ path, code }) => `${path} ${code}`).sort()).toEqual(
      slugs.map((slug) => `/events/${slug} E-${slug.toUpperCase()}`).sort(),
    );
  });

  it('derives every other code from the path', () => {
    for (const { code, path } of registry.filter((entry) => entry.code.startsWith('P-')))
      expect(code).toBe(`P-${path.split('/').filter(Boolean).join('-').toUpperCase()}`);
  });

  it('points only at existing files or pages of F2.1', () => {
    const missing = registry.filter(
      ({ path }) => !appPaths.has(path) && !existsSync(root + docFileOf(path)),
    );
    expect(missing).toEqual([]);
  });

  it('uses the title of the page', () => {
    const wrong = registry.filter(
      ({ code, path, title }) =>
        !code.startsWith('M-') && !appPaths.has(path) && frontMatterOf(path).title !== title,
    );
    expect(wrong).toEqual([]);
  });

  it('has breadcrumbs that QQ-safe mode leaves alone', () => {
    for (const { breadcrumb, code } of registry) {
      expect(toQqSafeText(breadcrumb)).toBe(breadcrumb);
      expect(toQqSafeText(`（站内搜索码 #${code}）`)).toBe(`（站内搜索码 #${code}）`);
      expect(breadcrumb).toMatch(/^SCSWiki(?: [^→]+)? → \S/);
    }
  });

  it('matches the entries printed in the contract', () => {
    expect(resolveQuickCode('M-OS')).toEqual({
      code: 'M-OS',
      path: '/materials/computer-os',
      title: '计算机操作系统',
      breadcrumb: 'SCSWiki 资料库 → 操作系统',
    });
    expect(resolveQuickCode('E-ICPC')?.breadcrumb).toBe('SCSWiki 活动与竞赛 → ICPC');
    expect(resolveQuickCode('P-SERVICES-TRANSFER-MAJOR')?.breadcrumb).toBe(
      'SCSWiki 办事指南 → 本科生转专业',
    );
    expect(resolveQuickCode('P-LEADERBOARD')?.breadcrumb).toBe('SCSWiki → 贡献榜');
    expect(resolveQuickCode('P-ACCOUNT-CONTRIBUTIONS')?.breadcrumb).toBe(
      'SCSWiki → 账号 → 我的贡献',
    );
    expect(resolveQuickCode('E-GSOC-2026')?.path).toBe('/events/gsoc-2026');
    expect(resolveQuickCode('P-START-SH')?.path).toBe('/start/sh');
  });
});

describe('resolveQuickCode', () => {
  it.each(['M-OS', '#M-OS', '＃M-OS', '  #m-os ', 'ｍ－ｏｓ', '＃Ｍ－ＯＳ', 'm-Os'])(
    'reads %s',
    (input) => expect(resolveQuickCode(input)?.code).toBe('M-OS'),
  );
  it.each([
    '',
    '#',
    '##M-OS',
    'M-',
    'M-NOPE',
    'OS',
    'M OS',
    '# M-OS',
    'M-OS/..',
    'X-OS',
    '__proto__',
  ])('does not resolve %j', (input) => expect(resolveQuickCode(input)).toBeNull());
  it('finds no code for a page without one', () => expect(quickCodeOf('/go')).toBeNull());
});
