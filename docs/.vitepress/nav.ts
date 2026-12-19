import type { DefaultTheme } from 'vitepress';
import { aboutSection, siteSections } from './site-map';

export const nav = [...siteSections, aboutSection].map((section) => ({
  activeMatch: section.activeMatch,
  // With activeMatch VitePress also tests each child URL as a regexp.
  // Link to the content anchor so an overview like /start/ cannot select every subpage.
  items: section.links.map(({ href, title }) => ({
    link: href.endsWith('/') ? href + '#VPContent' : href,
    text: title,
  })),
  text: section.title,
})) satisfies DefaultTheme.NavItem[];
