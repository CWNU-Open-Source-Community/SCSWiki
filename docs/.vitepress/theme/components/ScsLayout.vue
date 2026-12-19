<script setup lang="ts">
import DefaultTheme from 'vitepress/theme';
import { useData, withBase } from 'vitepress';
import { computed, onMounted, onUnmounted, provide, ref, watchPostEffect } from 'vue';
import { aboutSection, siteSections } from '../../site-map';
import LiquidGlass from '../home/LiquidGlass.vue';
import ReaderIcon from './ReaderIcon.vue';
import ScsAssistant from './ScsAssistant.vue';
import ScsCurrentPageTitle from './ScsCurrentPageTitle.vue';
import ScsFloatingActions from './ScsFloatingActions.vue';
import ScsNotFound from './ScsNotFound.vue';

const { Layout } = DefaultTheme;
const { page, frontmatter, hash } = useData();
const materialDoc = computed(() => frontmatter.value.pageClass === 'scs-material-doc');
const sections = [...siteSections, aboutSection];
const section = computed(() =>
  sections.find(({ activeMatch }) => new RegExp(activeMatch).test('/' + page.value.relativePath)),
);
const assistantTarget = ref<HTMLElement | null>(null);
const materialAssistant = ref<HTMLElement | null>(null);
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
  <Layout>
    <template #nav-bar-title-after>
      <ScsCurrentPageTitle />
    </template>
    <template #nav-bar-content-before>
      <span v-if="materialDoc" ref="materialAssistant" class="scs-material-assistant" />
    </template>
    <template #doc-before>
      <a v-if="section" class="scs-section-link" :href="withBase('/#' + section.id)">
        <ReaderIcon name="prev" />{{ section.title }}
      </a>
    </template>
    <template #not-found>
      <ScsNotFound />
    </template>
  </Layout>
  <ScsAssistant :target="materialAssistant ?? assistantTarget" />
  <ScsFloatingActions />
  <LiquidGlass />
</template>
