const metaEnv = typeof import.meta.env !== 'undefined' ? import.meta.env : undefined;

export const apiBase = (metaEnv?.VITE_SCS_ASSISTANT_API_BASE ?? '').replace(/\/+$/g, '');
export const apiEnabled = apiBase.length > 0;
export const apiMock = Boolean(
  typeof import.meta.env !== 'undefined' &&
  import.meta.env.DEV &&
  import.meta.env.VITE_SCS_API_MOCK === '1',
);
export const apiAvailable = apiEnabled || apiMock;

/**
 * Resolves an internal site path against Vite's configured BASE_URL without
 * importing the VitePress client runtime (so pure Node Vitest suites work).
 */
export function withSiteBase(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    return path;
  }
  const rawBase = (metaEnv as { readonly BASE_URL?: string } | undefined)?.BASE_URL ?? '/';
  const normalizedBase = rawBase.replace(/\/+$/g, '');
  return normalizedBase ? `${normalizedBase}${path}` : path;
}
