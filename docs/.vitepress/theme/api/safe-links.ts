import MarkdownIt from 'markdown-it';
import { withSiteBase } from './base';

const externalHttpRe = /^https?:\/\//i;
const unsafeSchemeRe = /^(javascript|data|vbscript|file):/i;

function stripControlAndSpace(value: string): string {
  let result = '';
  for (const ch of value) {
    if (ch.charCodeAt(0) > 0x20) {
      result += ch;
    }
  }
  return result;
}

export function isInternalSiteHref(href: string): boolean {
  return href.startsWith('/') && !href.startsWith('//') && !href.startsWith('/\\');
}

export function isExternalHttpHref(href: string): boolean {
  return externalHttpRe.test(href);
}

export function isSafeHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) {
    return false;
  }
  if (unsafeSchemeRe.test(stripControlAndSpace(trimmed))) {
    return false;
  }
  return isInternalSiteHref(trimmed) || isExternalHttpHref(trimmed) || trimmed.startsWith('#');
}

export function formatInternalHref(href: string): string {
  const hashIndex = href.indexOf('#');
  if (hashIndex === -1) {
    return withSiteBase(href);
  }
  const pathPart = href.slice(0, hashIndex) || '/';
  const hashPart = href.slice(hashIndex);
  return `${withSiteBase(pathPart)}${hashPart}`;
}

export function formatSourceHref(url: string): string {
  const trimmed = url.trim();
  if (isInternalSiteHref(trimmed)) {
    return formatInternalHref(trimmed);
  }
  if (isExternalHttpHref(trimmed)) {
    return trimmed;
  }
  return '#';
}

export function isHtmlRoutePath(pathname: string): boolean {
  const lastSegment = pathname.split('/').pop() ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex === -1) {
    return true;
  }
  const ext = lastSegment.slice(dotIndex + 1).toLowerCase();
  return ext === 'html' || ext === 'htm';
}

export function createSafeMarkdownRenderer(linkClass = 'scs-assistant__link'): MarkdownIt {
  const md = new MarkdownIt({
    breaks: true,
    html: false,
    linkify: false,
  });

  md.disable('image');
  md.validateLink = (url: string) => isSafeHref(url);

  const renderToken: NonNullable<typeof md.renderer.rules.link_open> = (
    tokens,
    idx,
    options,
    _env,
    self,
  ) => self.renderToken(tokens, idx, options);
  const defaultLinkOpen = md.renderer.rules.link_open ?? renderToken;

  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token) {
      const rawHref = (token.attrGet('href') ?? '').trim();
      if (isInternalSiteHref(rawHref)) {
        token.attrSet('href', formatInternalHref(rawHref));
        token.attrJoin('class', `${linkClass} is-internal`);
      } else if (isExternalHttpHref(rawHref)) {
        token.attrSet('href', rawHref);
        token.attrSet('target', '_blank');
        token.attrSet('rel', 'noopener noreferrer');
        token.attrJoin('class', `${linkClass} is-external`);
      } else if (rawHref.startsWith('#')) {
        token.attrSet('href', rawHref);
        token.attrJoin('class', `${linkClass} is-internal`);
      } else {
        token.attrSet('href', '#');
        token.attrJoin('class', linkClass);
      }
    }
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  return md;
}

let sharedSafeRenderer: MarkdownIt | null = null;

export function renderSafeMarkdown(mdText: string): string {
  if (!sharedSafeRenderer) {
    sharedSafeRenderer = createSafeMarkdownRenderer('scs-safe-md__link');
  }
  return sharedSafeRenderer.render(mdText);
}
