<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue';
import { useData, withBase } from 'vitepress';
import {
  toSitePagePath,
  usePageContributors,
  type PageContributor,
} from '../app/composables/usePageContributors';

type RawStaticContributor = {
  name: string;
  githubLogin?: string;
  githubId?: string;
};

const props = defineProps<{ path: string }>();
const { frontmatter } = useData();

const rootEl = ref<HTMLElement | null>(null);
const brokenAvatars = ref<Record<string, boolean>>({});

const isExempt = computed(() => Boolean(frontmatter.value.meta_exempt));

function isSafeGithubLogin(login?: string): login is string {
  return typeof login === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(login);
}

function buildStaticAvatarUrl(item: RawStaticContributor): string | null {
  if (typeof item.githubId === 'string' && /^\d+$/.test(item.githubId)) {
    return `https://avatars.githubusercontent.com/u/${item.githubId}?s=64`;
  }
  if (isSafeGithubLogin(item.githubLogin)) {
    return `https://github.com/${encodeURIComponent(item.githubLogin)}.png?size=64`;
  }
  return null;
}

const rawStaticList = computed<RawStaticContributor[]>(() => {
  const raw = frontmatter.value.scsContributors;
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is RawStaticContributor =>
    Boolean(
      entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name.trim(),
    ),
  );
});

const staticPeople = computed<PageContributor[]>(() =>
  rawStaticList.value.map((entry, idx) => {
    const key = entry.githubId
      ? `ghid:${entry.githubId}`
      : isSafeGithubLogin(entry.githubLogin)
        ? `gh:${entry.githubLogin.toLowerCase()}`
        : `static:${entry.name}:${idx}`;
    return {
      key,
      name: entry.name.trim(),
      handle: null,
      avatarUrl: buildStaticAvatarUrl(entry),
    };
  }),
);

const staticGithubMap = computed<Map<string, string>>(() => {
  const map = new Map<string, string>();
  rawStaticList.value.forEach((entry, idx) => {
    if (!isSafeGithubLogin(entry.githubLogin)) return;
    const key = entry.githubId ? `ghid:${entry.githubId}` : `gh:${entry.githubLogin.toLowerCase()}`;
    map.set(key, entry.githubLogin);
    map.set(`static:${entry.name}:${idx}`, entry.githubLogin);
  });
  return map;
});

const pathRef = toRef(props, 'path');
const { people, source, load } = usePageContributors(pathRef, staticPeople);

const visiblePeople = computed(() => people.value.slice(0, 8));
const totalCount = computed(() => people.value.length);
const sitePath = computed(() => toSitePagePath(props.path));

const reviseHref = computed(() =>
  withBase(`/contribute/revise?path=${encodeURIComponent(sitePath.value)}`),
);
const fixHref = computed(() =>
  withBase(`/contribute/fix?path=${encodeURIComponent(sitePath.value)}`),
);

function personHref(person: PageContributor): { href: string; external: boolean } | null {
  if (person.handle) {
    return {
      href: withBase(`/contributors/?u=${encodeURIComponent(person.handle)}`),
      external: false,
    };
  }
  if (source.value === 'static') {
    const ghLogin = staticGithubMap.value.get(person.key);
    if (ghLogin) {
      return {
        href: `https://github.com/${encodeURIComponent(ghLogin)}`,
        external: true,
      };
    }
  }
  return null;
}

function initialOf(name: string): string {
  const clean = name.trim();
  return clean ? clean.charAt(0).toUpperCase() : '?';
}

let observer: IntersectionObserver | null = null;

function disconnectObserver(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }
}

function observeStrip(): void {
  disconnectObserver();
  if (typeof window === 'undefined' || isExempt.value) return;

  const target = rootEl.value;
  if (!target) return;

  if (typeof IntersectionObserver === 'undefined') {
    void load();
    return;
  }

  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        disconnectObserver();
        void load();
      }
    },
    { rootMargin: '200px' },
  );
  observer.observe(target);
}

watch(
  () => props.path,
  () => {
    brokenAvatars.value = {};
    void nextTick(() => {
      observeStrip();
    });
  },
);

onMounted(() => {
  observeStrip();
});

onBeforeUnmount(() => {
  disconnectObserver();
});
</script>

<template>
  <section v-if="!isExempt" ref="rootEl" class="scs-page-contributors" aria-label="本页共建者">
    <div class="scs-page-contributors__main">
      <span class="scs-page-contributors__label">本页共建者</span>

      <ul v-if="visiblePeople.length > 0" class="scs-page-contributors__list">
        <li v-for="person in visiblePeople" :key="person.key" class="scs-page-contributors__item">
          <a
            v-if="personHref(person)"
            :href="personHref(person)!.href"
            :target="personHref(person)!.external ? '_blank' : undefined"
            :rel="personHref(person)!.external ? 'noopener noreferrer' : undefined"
            class="scs-page-contributors__person"
          >
            <span class="scs-page-contributors__avatar" aria-hidden="true">
              <img
                v-if="person.avatarUrl && !brokenAvatars[person.key]"
                :src="person.avatarUrl"
                alt=""
                width="26"
                height="26"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="brokenAvatars[person.key] = true"
              />
              <span v-else>{{ initialOf(person.name) }}</span>
            </span>
            <span class="scs-page-contributors__name">{{ person.name }}</span>
          </a>

          <span v-else class="scs-page-contributors__person is-plain">
            <span class="scs-page-contributors__avatar" aria-hidden="true">
              <img
                v-if="person.avatarUrl && !brokenAvatars[person.key]"
                :src="person.avatarUrl"
                alt=""
                width="26"
                height="26"
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="brokenAvatars[person.key] = true"
              />
              <span v-else>{{ initialOf(person.name) }}</span>
            </span>
            <span class="scs-page-contributors__name">{{ person.name }}</span>
          </span>
        </li>

        <li v-if="totalCount > 8" class="scs-page-contributors__more">等 {{ totalCount }} 人</li>
      </ul>

      <p v-else class="scs-page-contributors__empty">本页内容由 SCSWiki 维护组整理。</p>
    </div>

    <div class="scs-page-contributors__actions">
      <a :href="reviseHref" class="scs-page-contributors__action">改进本页</a>
      <a :href="fixHref" class="scs-page-contributors__action is-subtle">快速纠错</a>
    </div>
  </section>
</template>

<style scoped>
.scs-page-contributors {
  margin-top: 36px;
  padding: 14px 18px;
  min-height: 56px;
  border: 1px solid var(--inside-line);
  border-radius: 12px;
  background: color-mix(in srgb, var(--inside-bg) 72%, var(--inside-paper));
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 18px;
  box-sizing: border-box;
}

.scs-page-contributors__main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
  min-width: 0;
}

.scs-page-contributors__label {
  color: var(--inside-deep);
  font-size: 13.5px;
  font-weight: 620;
  line-height: 1.4;
  white-space: nowrap;
}

.scs-page-contributors__list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.scs-page-contributors__item {
  margin: 0;
  padding: 0;
}

.scs-page-contributors__person {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 2px 9px 2px 3px;
  border: 1px solid var(--inside-line);
  border-radius: 8px;
  background: var(--inside-paper);
  color: var(--inside-ink);
  font-size: 13px;
  font-weight: 510;
  line-height: 1.3;
  text-decoration: none;
  transition:
    border-color 140ms ease,
    color 140ms ease;
}

a.scs-page-contributors__person:hover {
  border-color: var(--inside-accent);
  color: var(--inside-accent);
}

.scs-page-contributors__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 9999px;
  background: var(--inside-soft);
  color: var(--inside-accent);
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1;
  overflow: hidden;
}

.scs-page-contributors__avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.scs-page-contributors__name {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.scs-page-contributors__more {
  margin: 0;
  padding: 0 4px;
  color: var(--inside-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.scs-page-contributors__empty {
  margin: 0;
  color: var(--inside-muted);
  font-size: 13.5px;
  line-height: 1.5;
}

.scs-page-contributors__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-page-contributors__action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  padding: 4px 12px;
  border: 1px solid var(--inside-line);
  border-radius: 8px;
  background: var(--inside-paper);
  color: var(--inside-accent);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.3;
  text-decoration: none;
  white-space: nowrap;
  transition:
    border-color 140ms ease,
    background-color 140ms ease,
    color 140ms ease;
}

.scs-page-contributors__action:hover {
  border-color: var(--inside-accent);
  background: var(--inside-soft);
}

.scs-page-contributors__action.is-subtle {
  color: var(--inside-deep);
}

.scs-page-contributors__action.is-subtle:hover {
  color: var(--inside-accent);
}

@media (max-width: 640px) {
  .scs-page-contributors {
    padding: 12px 14px;
    margin-top: 28px;
  }

  .scs-page-contributors__actions {
    width: 100%;
  }

  .scs-page-contributors__action {
    flex: 1;
    min-height: 38px;
  }
}
</style>
