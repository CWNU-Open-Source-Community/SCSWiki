<script setup lang="ts">
import DefaultTheme from 'vitepress/theme';
import { useData, withBase } from 'vitepress';
import { computed, onMounted, onUnmounted, provide, ref, watchPostEffect } from 'vue';
import { aboutSection, siteSections } from '../../site-map';
import { directories } from '../article';
import LiquidGlass from '../home/LiquidGlass.vue';
import ArticleTrail from './ArticleTrail.vue';
import ReaderIcon from './ReaderIcon.vue';
import ScsAssistant from './ScsAssistant.vue';
import ScsCurrentPageTitle from './ScsCurrentPageTitle.vue';
import ScsFloatingActions from './ScsFloatingActions.vue';
import ScsNotFound from './ScsNotFound.vue';
import '../article.css';

const { Layout } = DefaultTheme;
const { page, frontmatter, hash, theme } = useData();
const materialDoc = computed(() => frontmatter.value.pageClass === 'scs-material-doc');
const path = computed(() => page.value.relativePath);
const directory = computed(() => Boolean(directories[path.value]));
const topic = computed(() => {
  if (!path.value.includes('/') || path.value.endsWith('/index.md')) return;
  const href = '/' + path.value.split('/')[0] + '/';
  const title = theme.value.sidebar?.[href]?.[0]?.text;
  if (title && href !== '/events/') return { title, href };
});
const missing = computed(() => path.value === '404.md' || page.value.isNotFound);
const article = computed(
  () =>
    !materialDoc.value && (frontmatter.value.layout ?? 'doc') === 'doc' && !page.value.isNotFound,
);
const wide = computed(() =>
  ['start/xingshu-campus-map.md', 'course/xk.md', 'development/ai.md'].includes(path.value),
);
const sections = [...siteSections, aboutSection];
const section = computed(() =>
  sections.find(({ activeMatch }) => new RegExp(activeMatch).test('/' + page.value.relativePath)),
);
const assistantTarget = ref<HTMLElement | null>(null);
const readerAssistant = ref<HTMLElement | null>(null);
provide('scsAssistantTarget', assistantTarget);

// VitePress scrolls to headings without opening a surrounding disclosure.
watchPostEffect((onCleanup) => {
  if (!materialDoc.value || !hash.value) return;
  const anchors = document.querySelectorAll<HTMLAnchorElement>('.vp-doc details .header-anchor');
  const details = Array.from(anchors)
    .find((link) => link.hash === hash.value)
    ?.closest('details');
  if (!details) return;
  details.open = true;

  // The same outline link can be chosen again after manually collapsing it.
  const outline = document.querySelector('.scs-material-doc .VPLocalNav');
  const reopen = (event: Event) => {
    if (event.target instanceof HTMLAnchorElement && event.target.hash === hash.value) {
      details.open = true;
    }
  };
  outline?.addEventListener('click', reopen, true);
  onCleanup(() => outline?.removeEventListener('click', reopen, true));
});

function setNavState() {
  document.documentElement.classList.toggle('scs-nav-condensed', window.scrollY > 12);
}

onMounted(() => {
  setNavState();
  window.addEventListener('scroll', setNavState, { passive: true });
});

onUnmounted(() => window.removeEventListener('scroll', setNavState));
</script>

<template>
  <Layout
    :class="{
      'scs-article': article,
      'scs-directory': directory,
      'scs-missing': missing,
      'scs-wide': wide,
      'scs-languages': path === 'start/programming-languages.md',
    }"
  >
    <template #nav-bar-title-after>
      <ScsCurrentPageTitle />
    </template>
    <template #nav-bar-content-before>
      <span
        v-if="materialDoc || article || missing || path === 'events/index.md'"
        ref="readerAssistant"
        class="scs-reader-assistant"
      />
    </template>
    <template #doc-before>
      <nav v-if="section" class="article-breadcrumb" aria-label="当前位置">
        <a :href="withBase('/')">首页</a>
        <ReaderIcon name="next" />
        <a class="scs-section-link" :href="withBase('/#' + section.id)">{{ section.title }}</a>
        <template v-if="topic && topic.title !== section.title">
          <ReaderIcon name="next" />
          <a :href="withBase(topic.href)">{{ topic.title }}</a>
        </template>
      </nav>
    </template>
    <template #aside-outline-after>
      <ArticleTrail v-if="directory" :path="path" :section="section?.id" />
    </template>
    <template #doc-footer-before>
      <ArticleTrail v-if="article" :path="path" />
    </template>
    <!-- VitePress ships 404.html without prerendered Markdown for the initial page load. -->
    <template #page-top>
      <ScsNotFound v-if="path === '404.md'" />
    </template>
    <template #not-found>
      <ScsNotFound />
    </template>
  </Layout>
  <ScsAssistant :target="readerAssistant ?? assistantTarget" />
  <ScsFloatingActions />
  <LiquidGlass />
</template>
