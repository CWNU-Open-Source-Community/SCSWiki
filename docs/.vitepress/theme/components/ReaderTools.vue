<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { useData, withBase } from 'vitepress';
import { sectionHref, type SiteSection } from '../../site-map';
import ReaderIcon from './ReaderIcon.vue';

defineProps<{ section?: SiteSection }>();
const { isDark } = useData();
const notice = ref('');
let expire: ReturnType<typeof setTimeout>;
async function share() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    notice.value = '链接已复制';
  } catch {
    notice.value = '请从地址栏复制链接';
  }
  clearTimeout(expire);
  expire = setTimeout(() => {
    notice.value = '';
  }, 2000);
}
onBeforeUnmount(() => clearTimeout(expire));
</script>

<template>
  <div class="reader-toolbar">
    <nav class="reader-up" aria-label="返回上级">
      <a v-if="section" :href="withBase(sectionHref(section.id))">
        <ReaderIcon name="prev" />{{ section.title }}
      </a>
      <a v-else :href="withBase('/')"><ReaderIcon name="prev" />首页</a>
    </nav>
    <slot />
    <div class="reader-actions">
      <button type="button" aria-label="复制页面链接" @click="share">
        <ReaderIcon :name="notice === '链接已复制' ? 'check' : 'link'" />
      </button>
      <span role="status">{{ notice }}</span>
      <button
        type="button"
        aria-label="切换深色模式"
        :aria-pressed="isDark"
        @click="isDark = !isDark"
      >
        <ReaderIcon :name="isDark ? 'sun' : 'moon'" />
      </button>
    </div>
  </div>
</template>
