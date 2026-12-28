<script setup lang="ts">
import {
  defineAsyncComponent,
  inject,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { getScrollOffset, useData, withBase } from 'vitepress';
import { sectionHref, siteSections } from '../../site-map';
import { MOBILE_APP_NAV_HREF, MOBILE_APP_NAV_TEXT } from '../home/mobile-app';
import SelectionMarker from '../home/SelectionMarker.vue';
import AccountMenu from './AccountMenu.vue';
import '../home/home.css';

const HomeSearch = defineAsyncComponent(() => import('../home/HomeSearch.vue'));

defineProps<{ active?: string }>();
const searchOpen = defineModel<boolean>('searchOpen', { required: true });
const { page, hash } = useData();
const assistantTarget = inject('scsAssistantTarget', ref<HTMLElement | null>(null));
const bar = ref<HTMLElement>();
const menuButton = ref<HTMLButtonElement>();
const findButton = ref<HTMLButtonElement>();
const menuOpen = ref(false);
let origin: HTMLElement | undefined;
let searchScroll = 0;

function reset() {
  menuOpen.value = searchOpen.value = false;
}

function followLink(event: MouseEvent) {
  const link = (event.target as Element).closest('a');
  if (!link || link.target || link.hasAttribute('download') || link.origin !== location.origin)
    return;
  // Reselecting the current page or heading doesn't trigger a route change.
  const fromPanel = menuOpen.value || searchOpen.value;
  reset();
  if (link.pathname !== location.pathname) return;
  if (!link.hash) {
    if (!fromPanel) return;
    nextTick(() => {
      const destination = document.querySelector<HTMLElement>('#reader-content, .air-return');
      destination?.focus({ preventScroll: true });
    });
    return;
  }
  // VitePress measured this heading while search was hiding the document.
  requestAnimationFrame(() => {
    const target = document.getElementById(decodeURIComponent(link.hash.slice(1)));
    if (!target) return;
    const details = target.closest('details');
    if (details) details.open = true;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    const top = Math.max(
      0,
      window.scrollY + target.getBoundingClientRect().top - getScrollOffset(),
    );
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
  });
}

function closeOnLeave(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null))
    menuOpen.value = false;
}
function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value)
    nextTick(() => bar.value?.querySelector<HTMLElement>('.air-topics a')?.focus());
}
function closeSearch() {
  searchOpen.value = false;
  nextTick(() => {
    window.scrollTo(0, searchScroll);
    origin?.focus({ preventScroll: true });
  });
}
function toggleSearch() {
  if (searchOpen.value) {
    closeSearch();
    return;
  }
  const focused = document.activeElement;
  origin = focused instanceof HTMLElement && focused !== document.body ? focused : findButton.value;
  if (menuOpen.value) origin = menuButton.value;
  searchScroll = window.scrollY;
  menuOpen.value = false;
  searchOpen.value = true;
  window.scrollTo(0, 0);
}
function handleKey(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    document.querySelector('dialog[open]')
  )
    return;
  if (event.key === 'Escape') {
    if (menuOpen.value) {
      menuOpen.value = false;
      menuButton.value?.focus();
    } else if (searchOpen.value) {
      event.preventDefault();
      closeSearch();
    }
    return;
  }
  if (
    event.altKey ||
    (event.target instanceof Element &&
      event.target.closest('input,textarea,select,[contenteditable]') &&
      !event.target.closest('.air-query'))
  )
    return;
  if (
    (event.key === '/' && !event.metaKey && !event.ctrlKey && !searchOpen.value) ||
    (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))
  ) {
    event.preventDefault();
    toggleSearch();
  }
}

watch([page, hash], reset);
onMounted(() => window.addEventListener('keydown', handleKey));
onBeforeUnmount(() => window.removeEventListener('keydown', handleKey));
defineExpose({ toggleSearch });
</script>

<template>
  <header
    ref="bar"
    class="air-bar"
    @click.exact="followLink"
    :data-open="menuOpen || undefined"
    @focusout="closeOnLeave"
  >
    <div class="air-wrap air-line">
      <a :href="withBase('/')" class="air-logo" aria-label="SCSWiki 首页">
        <img :src="withBase('/logo.svg')" width="36" height="34" alt="" />
        <span>SCSWiki</span>
      </a>
      <nav class="air-topics" id="air-topics" aria-label="知识库栏目">
        <SelectionMarker :selected="active" />
        <a
          v-for="item in siteSections"
          :key="item.id"
          :href="withBase(sectionHref(item.id))"
          :aria-current="active === item.id ? 'page' : undefined"
          >{{ item.title }}</a
        >
        <a :href="withBase(MOBILE_APP_NAV_HREF)" class="air-topic-app">{{ MOBILE_APP_NAV_TEXT }}</a>
      </nav>
      <div class="air-actions">
        <span class="air-assistant" ref="assistantTarget"></span>
        <button
          ref="findButton"
          class="air-icon air-find"
          type="button"
          aria-label="搜索"
          aria-controls="air-lookup"
          :aria-expanded="searchOpen"
          @click="toggleSearch"
        >
          <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
        </button>
        <AccountMenu />
        <a
          class="air-icon air-github"
          aria-label="在 GitHub 上查看 SCSWiki"
          href="https://github.com/CWNU-Open-Source-Community/SCSWiki"
          target="_blank"
          rel="noopener noreferrer"
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path
              d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.79-.26.79-.56v-2.17c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.78 1.2 1.78 1.2 1.03 1.77 2.71 1.26 3.37.97.11-.75.4-1.26.73-1.55-2.58-.29-5.29-1.29-5.29-5.74 0-1.27.45-2.31 1.2-3.12-.12-.3-.52-1.48.12-3.08 0 0 .97-.31 3.19 1.19a11.15 11.15 0 0 1 5.8 0c2.22-1.5 3.19-1.19 3.19-1.19.64 1.6.24 2.78.12 3.08.75.81 1.2 1.85 1.2 3.12 0 4.46-2.72 5.44-5.3 5.73.42.36.79 1.06.79 2.14v3.19c0 .31.21.67.8.56A11.6 11.6 0 0 0 12 .7Z"
            />
          </svg>
        </a>
        <button
          class="air-icon air-menu"
          type="button"
          ref="menuButton"
          :aria-label="menuOpen ? '关闭栏目' : '打开栏目'"
          :aria-expanded="menuOpen"
          @click="toggleMenu"
          aria-controls="air-topics"
        >
          <svg class="line" aria-hidden="true" viewBox="0 0 24 24">
            <path d="M3 9H21" />
            <path d="M3 15H21" />
          </svg>
        </button>
      </div>
    </div>
  </header>
  <main v-if="searchOpen" @click.exact="followLink">
    <HomeSearch @close="closeSearch" />
  </main>
  <div v-else id="air-lookup" hidden></div>
</template>
