<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  defineComponent,
  h,
  onMounted,
  ref,
  type Component,
} from 'vue';
import { appViewLoaders, type AppView } from './views';

const props = defineProps<{ view: AppView }>();

const hydrated = ref(false);
onMounted(() => {
  hydrated.value = true;
});

const LoadingFallback = defineComponent({
  name: 'ScsAppLoading',
  setup() {
    return () => h('p', { class: 'scs-app-loading', role: 'status' }, '正在载入…');
  },
});

const cachedViews = new Map<AppView, Component>();

function resolveAsyncView(view: AppView): Component {
  let cached = cachedViews.get(view);
  if (!cached) {
    cached = defineAsyncComponent({
      loader: appViewLoaders[view],
      loadingComponent: LoadingFallback,
      delay: 0,
    });
    cachedViews.set(view, cached);
  }
  return cached;
}

const activeView = computed(() => resolveAsyncView(props.view));
</script>

<template>
  <div class="scs-app-host" :data-scs-view="view">
    <p v-if="!hydrated" class="scs-app-loading" role="status">正在载入…</p>
    <ClientOnly>
      <component :is="activeView" />
    </ClientOnly>
    <noscript>此功能需要启用 JavaScript。也可以通过 GitHub 表单或交流群反馈。</noscript>
  </div>
</template>

<style scoped>
.scs-app-host {
  min-width: 0;
}

.scs-app-loading {
  margin: 16px 0;
  color: var(--scs-text-secondary);
  font-size: 14px;
  line-height: 1.6;
}
</style>
