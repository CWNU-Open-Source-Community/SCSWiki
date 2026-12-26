<script setup lang="ts">
import { useData, useRoute, withBase } from 'vitepress';
import { computed, defineAsyncComponent, provide, ref, watch } from 'vue';
import { legacyGuideHref } from '../home/routes';
import { courses } from '../home/catalog';
import CourseBadge from '../home/CourseBadge.vue';
import { aboutSection, siteSections } from '../../site-map';
import { directories, readerArt } from '../article';
import LiquidGlass from '../home/LiquidGlass.vue';
import ArticleTrail from './ArticleTrail.vue';
import PageContributors from './PageContributors.vue';
import ReaderHeader from './ReaderHeader.vue';
import ReaderTools from './ReaderTools.vue';
import ReaderFooter from './ReaderFooter.vue';
import ReaderNav from './ReaderNav.vue';
import ScsAssistant from './ScsAssistant.vue';
import ScsFloatingActions from './ScsFloatingActions.vue';

const HomePage = defineAsyncComponent(() => import('./HomePage.vue'));
const ScsNotFound = defineAsyncComponent(() => import('./ScsNotFound.vue'));
const { page, frontmatter, hash } = useData();
const route = useRoute();
const path = computed(() => page.value.relativePath);
const missing = computed(() => path.value === '404.md' || page.value.isNotFound);
const home = computed(() => frontmatter.value.layout === 'guide' && !missing.value);
const isApp = computed(() => Boolean(frontmatter.value.scsApp));
const isReview = computed(() => path.value.startsWith('review/'));
watch(
  [path, hash],
  () => {
    if (typeof window === 'undefined' || path.value !== 'index.md') return;
    const target = legacyGuideHref(window.location.hash);
    if (target) window.location.replace(withBase(target) + window.location.search);
  },
  { immediate: true },
);
const materialDoc = computed(() => frontmatter.value.pageClass === 'scs-material-doc');
const book = computed(() =>
  materialDoc.value
    ? courses.find((item) => item.overview + '.md' === '/' + path.value)
    : undefined,
);
const directory = computed(() => Boolean(directories[path.value]));
const wide = computed(() =>
  ['start/xingshu-campus-map.md', 'course/xk.md', 'development/ai.md'].includes(path.value),
);
const fullWidth = computed(() => wide.value || directory.value || materialDoc.value);
const sections = [...siteSections, aboutSection];
const section = computed(() =>
  sections.find(({ activeMatch }) => new RegExp(activeMatch).test('/' + path.value)),
);
const artwork = computed(() => readerArt(path.value, section.value?.id));
const assistantTarget = ref<HTMLElement | null>(null);
provide('scsAssistantTarget', assistantTarget);
const searchOpen = ref(false);
watch(path, () => {
  searchOpen.value = false;
});
</script>

<template>
  <HomePage v-if="home" />
  <div
    v-else
    class="site-reader"
    :class="{
      'scs-material-doc': materialDoc,
      'is-events': path === 'events/index.md',
      'is-app': isApp,
      'is-review': isReview,
    }"
  >
    <a class="reader-skip" href="#reader-content">跳到正文</a>
    <ReaderHeader v-if="!isReview" :active="section?.id" v-model:search-open="searchOpen" />
    <div v-show="!searchOpen" id="reader-content" tabindex="-1" class="reader-page">
      <ReaderTools v-if="!missing && !isApp" :key="'tools-' + path" :section="section">
        <ReaderNav v-if="fullWidth" wide :section-title="section?.title" />
      </ReaderTools>
      <ScsNotFound v-if="missing" />
      <Content v-else-if="path === 'events/index.md'" />
      <main v-else-if="frontmatter.scsApp" :key="path" class="reader-main reader-full scs-app-page">
        <article id="reader-article" class="reader-article">
          <Content class="vp-doc scs-app-doc" />
        </article>
      </main>
      <template v-else>
        <main
          :key="path"
          class="reader-main"
          :class="{
            'reader-full': fullWidth,
            'scs-directory': directory,
            'scs-languages': path === 'start/programming-languages.md',
            'reader-event': frontmatter.event,
          }"
        >
          <ReaderNav v-if="!fullWidth" :section-title="section?.title" />
          <article
            id="reader-article"
            class="reader-article"
            :class="{ 'has-art': artwork, 'has-book': book }"
            :style="
              artwork
                ? {
                    '--reader-art':
                      'url(' + withBase('/images/sections/' + artwork + '.webp') + ')',
                  }
                : undefined
            "
          >
            <CourseBadge v-if="book" :course="book.id" />
            <Content
              class="vp-doc"
              :class="route.path.replace(/[./]+/g, '_').replace(/_html$/, '')"
            />
            <PageContributors v-if="!frontmatter.meta_exempt" :path="path" />
            <ArticleTrail v-if="!materialDoc" :path="path" />
          </article>
          <aside v-if="directory" class="reader-discover">
            <ArticleTrail :path="path" :section="section?.id" />
          </aside>
        </main>
      </template>
      <ReaderFooter v-if="!isReview" :key="path" :path="path" :missing="missing" />
    </div>
  </div>
  <ScsAssistant :target="assistantTarget" />
  <ScsFloatingActions />
  <LiquidGlass />
</template>

<style>
.site-reader.is-app:not(.is-review) {
  background: var(--scs-bg-canvas);
}

.site-reader.is-app:not(.is-review) .scs-app-page {
  padding-block: 22px 32px;
}

.site-reader.is-app:not(.is-review) .scs-app-doc > div > h1 {
  font-size: clamp(22px, 2.2vw, 28px);
  font-weight: 650;
  line-height: 1.28;
  padding: 2px 0 14px;
}

.site-reader.is-app:not(.is-review) .scs-app-doc > div > .content-meta:first-child {
  margin: -6px 0 12px;
}

.site-reader.is-app:not(.is-review) .scs-app-doc > div > p {
  margin-block: 0 18px;
  font-size: 14px;
  line-height: 1.65;
  color: var(--scs-text-secondary);
}

/* Keep the single semantic <h1> for SSR & axe-core while hiding duplicate visual headers when an app view mounts its own hero */
.site-reader.is-review .scs-app-doc > div > h1,
.site-reader.is-app .scs-app-doc:has([data-scs-own-header]) > div > h1 {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

.site-reader.is-app
  .scs-app-doc:has([data-scs-view='leaderboard'] [data-scs-own-header])
  > div
  > :is(.content-meta, p) {
  display: none;
}

/* Full-bleed desktop workspace for the 0-2px Maintainer Review Console */
.site-reader.is-review {
  --reader-width: 100%;
  --vp-nav-height: 0px;
  background: var(--scs-bg-canvas);
}

.site-reader.is-review .reader-page {
  min-height: 100svh;
}

.site-reader.is-review .scs-app-page {
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 0;
}
</style>
