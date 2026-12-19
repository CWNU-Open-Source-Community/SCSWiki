<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';
import MaterialPreview from './MaterialPreview.vue';

const props = defineProps<{
  src: string;
  title: string;
  downloadName: string;
  pages: number;
  loading?: 'eager' | 'lazy';
}>();

const root = ref<HTMLElement>();
const visible = ref(props.loading === 'eager');
let observer: IntersectionObserver | undefined;

onMounted(() => {
  if (visible.value) return;
  observer = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      visible.value = true;
      observer?.disconnect();
    },
    { rootMargin: '180px' },
  );
  observer.observe(root.value!);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div class="pdf-reader" ref="root">
    <MaterialPreview
      v-if="visible"
      :key="src"
      :file="{ href: src, title, format: 'PDF' }"
      :download-name="downloadName"
      :pages="pages"
    />
    <a v-else :href="withBase(src)" :download="downloadName">下载《{{ title }}》PDF</a>
  </div>
</template>

<style scoped>
.pdf-reader {
  margin: 15px 0 25px;
}
.pdf-reader > a {
  display: block;
  min-height: 240px;
}
</style>
