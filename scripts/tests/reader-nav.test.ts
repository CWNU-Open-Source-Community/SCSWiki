import { describe, expect, it } from 'vitest';
import { sidebar } from '../../docs/.vitepress/sidebar';
import { readerTopics } from '../../docs/.vitepress/theme/reader-nav';
import { resolveInternalLink } from '../check-internal-links';

describe('阅读页专题导航', () => {
  it.each([
    ['start/index.md', '/start/'],
    ['start/accommodation.md', '/start/accommodation'],
    ['materials/c.md', '/materials/c'],
    ['course/xk.md', '/course/xk'],
    ['events/bdci.md', '/events/bdci'],
  ])('在 %s 中只选中当前页面，保留各组链接', (path, current) => {
    const groups = readerTopics(sidebar, path);
    const links = groups.flatMap((group) => group.links);
    expect(links.filter((item) => item.current).map((item) => item.link)).toEqual([current]);
    for (const { link } of links) {
      expect(resolveInternalLink('docs/' + path, link).ok, link).toBe(true);
    }
  });

  it('活动详情保留活动分组和跨专题入口', () => {
    const groups = readerTopics(sidebar, 'events/bdci.md');
    expect(groups[0].links.map((item) => item.link)).toContain('/competitions/');
    expect(groups.find((group) => group.links.some((item) => item.current))?.title).toBe(
      '学科竞赛',
    );
  });

  it('不为只有当前页或没有配置的栏目创建空菜单', () => {
    expect(readerTopics(sidebar, 'sponsor/index.md')).toEqual([]);
    expect(readerTopics(sidebar, '404.md')).toEqual([]);
  });
});
