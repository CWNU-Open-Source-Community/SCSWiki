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
import ReaderHeader from './ReaderHeader.vue';
import ReaderTools from './ReaderTools.vue';
import ReaderFooter from './ReaderFooter.vue';
import ReaderNav from './ReaderNav.vue';
import ScsAssistant from './ScsAssistant.vue';
import ScsFloatingActions from './ScsFloatingActions.vue';
import ScsNotFound from './ScsNotFound.vue';

const HomePage = defineAsyncComponent(() => import('./HomePage.vue'));
const { page, frontmatter, hash } = useData();
const route = useRoute();
const path = computed(() => page.value.relativePath);
const missing = computed(() => path.value === '404.md' || page.value.isNotFound);
const home = computed(() => frontmatter.value.layout === 'guide' && !missing.value);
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
    :class="{ 'scs-material-doc': materialDoc, 'is-events': path === 'events/index.md' }"
  >
    <a class="reader-skip" href="#reader-content">跳到正文</a>
    <ReaderHeader :active="section?.id" v-model:search-open="searchOpen" />
    <div v-show="!searchOpen" id="reader-content" tabindex="-1" class="reader-page">
      <ReaderTools v-if="!missing" :key="'tools-' + path" :section="section">
        <ReaderNav v-if="fullWidth" wide :section-title="section?.title" />
      </ReaderTools>
      <ScsNotFound v-if="missing" />
      <Content v-else-if="path === 'events/index.md'" />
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
            <ArticleTrail v-if="!materialDoc" :path="path" />
          </article>
          <aside v-if="directory" class="reader-discover">
            <ArticleTrail :path="path" :section="section?.id" />
          </aside>
        </main>
      </template>
      <ReaderFooter :key="path" :path="path" :missing="missing" />
    </div>
  </div>
  <ScsAssistant :target="assistantTarget" />
  <ScsFloatingActions />
  <LiquidGlass />
</template>
