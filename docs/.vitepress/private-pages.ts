export const privatePages: readonly string[] = [
  'contribute/material',
  'contribute/event',
  'contribute/revise',
  'contribute/faq',
  'contribute/fix',
  'account/',
  'account/login',
  'account/return',
  'account/identities',
  'account/qq',
  'account/device',
  'account/contributions',
  'account/contribution',
  'contributors/',
  'review/',
  'review/item',
  'go',
];

const privatePageSet = new Set<string>(privatePages);
const privateDirectoryRoots = new Set<string>(['account', 'contributors', 'review']);

export function normalizeSitemapUrl(url: string): string {
  const withoutOrigin = url.replace(/^https?:\/\/[^/]+/i, '');
  const withoutQueryOrHash = withoutOrigin.split(/[?#]/, 1)[0] ?? '';
  const withoutLeadingSlash = withoutQueryOrHash.replace(/^\/+/, '');
  if (!withoutLeadingSlash) return '';
  return withoutLeadingSlash
    .replace(/(^|\/)index\.(?:html|md)$/i, '$1')
    .replace(/\.(?:html|md)$/i, '');
}

export function isPrivatePageUrl(url: string): boolean {
  const normalized = normalizeSitemapUrl(url);
  if (!normalized) return false;
  if (privatePageSet.has(normalized)) return true;
  return privateDirectoryRoots.has(normalized);
}
