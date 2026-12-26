import { getCurrentInstance, onBeforeUnmount, onMounted, readonly, ref, type Ref } from 'vue';

export const QUERY_CHANGE_EVENT = 'scs:query-change';

const HISTORY_PATCHED_FLAG = '__scsHistoryPatched__';

function ensureHistoryPatched(): void {
  if (typeof window === 'undefined' || typeof window.history === 'undefined') {
    return;
  }
  const hist = window.history as History & { [HISTORY_PATCHED_FLAG]?: boolean };
  if (hist[HISTORY_PATCHED_FLAG]) {
    return;
  }
  hist[HISTORY_PATCHED_FLAG] = true;

  const originalPush = hist.pushState.bind(hist);
  const originalReplace = hist.replaceState.bind(hist);

  hist.pushState = function patchedPushState(data, unused, url) {
    originalPush(data, unused, url);
    window.dispatchEvent(new Event(QUERY_CHANGE_EVENT));
  };

  hist.replaceState = function patchedReplaceState(data, unused, url) {
    originalReplace(data, unused, url);
    window.dispatchEvent(new Event(QUERY_CHANGE_EVENT));
  };
}

function readEmpty<K extends string>(keys: readonly K[]): Record<K, string> {
  const out = {} as Record<K, string>;
  for (const key of keys) {
    out[key] = '';
  }
  return out;
}

function readFromSearch<K extends string>(keys: readonly K[], search: string): Record<K, string> {
  const params = new URLSearchParams(search);
  const out = {} as Record<K, string>;
  for (const key of keys) {
    out[key] = params.get(key) ?? '';
  }
  return out;
}

function shallowEqualRecord<K extends string>(
  a: Record<K, string>,
  b: Record<K, string>,
  keys: readonly K[],
): boolean {
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

export function useQueryParams<K extends string>(
  keys: readonly K[],
): {
  values: Readonly<Ref<Record<K, string>>>;
  set(patch: Partial<Record<K, string | undefined>>, options?: { push?: boolean }): void;
} {
  const initial =
    typeof window !== 'undefined' ? readFromSearch(keys, window.location.search) : readEmpty(keys);
  const valuesRef = ref<Record<K, string>>(initial) as Ref<Record<K, string>>;

  const syncFromWindow = () => {
    if (typeof window === 'undefined') return;
    const next = readFromSearch(keys, window.location.search);
    if (!shallowEqualRecord(valuesRef.value, next, keys)) {
      valuesRef.value = next;
    }
  };

  const set = (patch: Partial<Record<K, string | undefined>>, options?: { push?: boolean }) => {
    if (typeof window === 'undefined') return;
    ensureHistoryPatched();

    const params = new URLSearchParams(window.location.search);
    for (const key of Object.keys(patch) as K[]) {
      const val = patch[key];
      if (val === undefined || val === '') {
        params.delete(key);
      } else {
        params.set(key, val);
      }
    }

    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    if (options?.push) {
      window.history.pushState(window.history.state, '', nextUrl);
    } else {
      window.history.replaceState(window.history.state, '', nextUrl);
    }
    syncFromWindow();
  };

  if (getCurrentInstance()) {
    onMounted(() => {
      ensureHistoryPatched();
      syncFromWindow();
      window.addEventListener('popstate', syncFromWindow);
      window.addEventListener(QUERY_CHANGE_EVENT, syncFromWindow);
    });
    onBeforeUnmount(() => {
      if (typeof window === 'undefined') return;
      window.removeEventListener('popstate', syncFromWindow);
      window.removeEventListener(QUERY_CHANGE_EVENT, syncFromWindow);
    });
  } else if (typeof window !== 'undefined') {
    ensureHistoryPatched();
  }

  return {
    values: readonly(valuesRef) as Readonly<Ref<Record<K, string>>>,
    set,
  };
}
