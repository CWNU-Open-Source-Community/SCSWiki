// Repository constant on purpose: CI must not depend on an environment variable.
export const MATERIAL_CDN_ORIGIN = 'https://files.scswiki.com';
export const MATERIAL_CDN_PREFIX = '/public/materials/';

export function materialCdnBase(courseKey: string) {
  return `${MATERIAL_CDN_ORIGIN}${MATERIAL_CDN_PREFIX}${courseKey}/`;
}

export function isMaterialCdnHref(href: string) {
  return href.startsWith(MATERIAL_CDN_ORIGIN + MATERIAL_CDN_PREFIX);
}
