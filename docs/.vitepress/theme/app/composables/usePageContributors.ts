import { readonly, ref, watch, type ComputedRef, type Ref } from 'vue';
import { apiAvailable } from '../../api/base';

export type PageContributor = {
  key: string;
  name: string;
  handle: string | null;
  avatarUrl: string | null;
};

/**
 * Pure equivalent of `pagePathOfDocFile` without importing `@scswiki/shared/contracts/submissions`
 * so the reader entry chunk never pulls in `zod`.
 */
export function toSitePagePath(relativePath: string): string {
  const cleaned = relativePath
    .replace(/^\/+/, '')
    .replace(/\.md$/, '')
    .replace(/(^|\/)index$/, '$1');
  return `/${cleaned}`;
}

export function usePageContributors(
  path: Ref<string>,
  initialStatic?: Ref<PageContributor[]> | ComputedRef<PageContributor[]>,
): {
  people: Readonly<Ref<PageContributor[]>>;
  source: Readonly<Ref<'static' | 'ledger'>>;
  load(): Promise<void>;
} {
  const peopleRef = ref<PageContributor[]>(initialStatic ? [...initialStatic.value] : []);
  const sourceRef = ref<'static' | 'ledger'>('static');
  let loadedSitePath: string | null = null;
  let inFlightPromise: Promise<void> | null = null;
  let inFlightSitePath: string | null = null;

  watch(
    () => path.value,
    () => {
      loadedSitePath = null;
      inFlightPromise = null;
      inFlightSitePath = null;
      sourceRef.value = 'static';
      peopleRef.value = initialStatic ? [...initialStatic.value] : [];
    },
  );

  if (initialStatic) {
    watch(
      () => initialStatic.value,
      (nextStatic) => {
        if (sourceRef.value === 'static') {
          peopleRef.value = [...nextStatic];
        }
      },
    );
  }

  async function load(): Promise<void> {
    if (typeof window === 'undefined' || !apiAvailable) {
      return;
    }

    const rawPath = path.value?.trim();
    if (!rawPath) {
      return;
    }

    const sitePath = toSitePagePath(rawPath);
    if (loadedSitePath === sitePath) {
      return;
    }
    if (inFlightPromise && inFlightSitePath === sitePath) {
      return inFlightPromise;
    }

    inFlightSitePath = sitePath;
    const currentPromise = (async () => {
      try {
        const [{ useApi }, { pageContributorsResponseSchema }, { ROUTES }] = await Promise.all([
          import('../../api/client'),
          import('@scswiki/shared/contracts/profile'),
          import('@scswiki/shared/routes'),
        ]);

        const res = await useApi().request(ROUTES.pageContributors, {
          method: 'GET',
          query: { path: sitePath },
          timeoutMs: 2_500,
          schema: pageContributorsResponseSchema,
        });

        if (toSitePagePath(path.value) !== sitePath) {
          return;
        }

        loadedSitePath = sitePath;
        if (res.items.length > 0) {
          peopleRef.value = res.items.map((item, idx) => ({
            key: item.handle ?? `${item.source}:${item.displayName}:${idx}`,
            name: item.displayName,
            handle: item.handle,
            avatarUrl: item.avatarUrl,
          }));
          sourceRef.value = 'ledger';
        } else if (!initialStatic || initialStatic.value.length === 0) {
          peopleRef.value = [];
          sourceRef.value = 'ledger';
        }
      } catch (err) {
        // F3.7: Static reading must survive an API outage with a silent warning and zero error block.
        console.warn('[SCSWiki] 页面共建者加载降级为静态数据：', err);
      } finally {
        if (inFlightSitePath === sitePath) {
          inFlightPromise = null;
          inFlightSitePath = null;
        }
      }
    })();

    inFlightPromise = currentPromise;
    return currentPromise;
  }

  return {
    people: readonly(peopleRef) as Readonly<Ref<PageContributor[]>>,
    source: readonly(sourceRef),
    load,
  };
}
