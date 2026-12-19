import type { DefaultTheme } from 'vitepress';

export function readerTopics(sidebar: DefaultTheme.Sidebar | undefined, path: string) {
  if (!sidebar || Array.isArray(sidebar)) return [];
  const source = sidebar['/' + path.split('/')[0] + '/'];
  const groups = Array.isArray(source) ? source : source?.items;
  const current = '/' + path.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
  const topics = (groups ?? []).flatMap((group) => {
    const links = (group.items ?? []).flatMap(({ text, link }) =>
      text && link ? [{ text, link, current: link === current }] : [],
    );
    return links.length ? [{ title: group.text, links }] : [];
  });
  return topics.some((group) => group.links.some((item) => !item.current)) ? topics : [];
}

export function readerHeadings(article: HTMLElement) {
  const headings = article.querySelectorAll<HTMLElement>('.vp-doc :is(h2, h3)[id]');
  return Array.from(headings).flatMap((heading) => {
    if (!heading.id || heading.classList.contains('ignore-header')) return [];
    const label = heading.cloneNode(true) as HTMLElement;
    label
      .querySelectorAll('.header-anchor, .VPBadge, [aria-hidden="true"]')
      .forEach((el) => el.remove());
    const text = label.textContent?.trim();
    return text ? [{ heading, text, id: heading.id, nested: heading.tagName === 'H3' }] : [];
  });
}
