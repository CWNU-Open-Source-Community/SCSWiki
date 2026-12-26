<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import { useData } from 'vitepress';
import type MiniSearch from 'minisearch';
import { resolveQuickCode } from '@scswiki/shared/quick-codes';
import { searchCatalog, type Entry } from './catalog';
import { shortcuts } from '../../site-map';
import MaterialPreview from '../components/MaterialPreview.vue';
import ReaderIcon from '../components/ReaderIcon.vue';
import HomeRow from './HomeRow.vue';

defineEmits<{ close: [] }>();
const { localeIndex, site } = useData();
const query = ref('');
const preview = ref<Entry>();
const input = ref<HTMLInputElement>();
const results = ref<HTMLElement>();
const index = shallowRef<MiniSearch<{ title: string; titles: string[] }>>();
const failed = ref(false);

onMounted(async () => {
  input.value?.focus({ preventScroll: true });
  try {
    const [{ default: MiniSearch }, { default: loaders }] = await Promise.all([
      import('minisearch'),
      import('@localSearchIndex'),
    ]);
    const data = await loaders[localeIndex.value]();
    index.value = MiniSearch.loadJSON(data.default, {
      fields: ['title', 'titles', 'text'],
      storeFields: ['title', 'titles'],
      searchOptions: { fuzzy: 0.2, prefix: true, boost: { title: 4, text: 2, titles: 1 } },
    });
  } catch (error) {
    failed.value = true;
    console.warn('全站索引加载失败', error);
  }
});

const entries = computed<Entry[]>(() => {
  const term = query.value.trim();
  if (!term) return shortcuts;
  const matches = searchCatalog(term);
  if (matches[0]?.isQuickCode || resolveQuickCode(term)) return matches;
  const seen = new Set(matches.map((item) => item.href));
  for (const hit of index.value?.search(term) ?? []) {
    // VitePress includes the site base in search IDs. HomeRow applies it for all links.
    const href = '/' + String(hit.id).slice(site.value.base.length);
    if (!seen.has(href)) {
      matches.push({ title: hit.title, href, note: hit.titles.join(' · ') });
      seen.add(href);
    }
    if (matches.length >= 24) break;
  }
  return matches;
});

function navigate(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey)
    return;
  const rows = Array.from(results.value!.querySelectorAll<HTMLElement>('.air-row'));
  if (!rows.length) return;
  if (event.key === 'Enter' && event.target === input.value) {
    event.preventDefault();
    rows[0].click();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const current = rows.findIndex((row) => row === event.target);
    const next = current + (event.key === 'ArrowDown' ? 1 : -1);
    (rows[next] ?? input.value)?.focus();
  }
}
</script>
<template>
  <section class="air-lookup air-wrap" id="air-lookup" aria-label="搜索知识库" @keydown="navigate">
    <div class="air-query">
      <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
      <input
        ref="input"
        v-model="query"
        type="search"
        aria-label="搜索课程、资料和校园服务"
        placeholder="搜索课程、资料和校园服务"
        autocomplete="off"
        spellcheck="false"
        aria-controls="air-results"
        enterkeyhint="search"
      />
      <button
        class="air-close air-icon"
        type="button"
        aria-label="取消搜索"
        @click="$emit('close')"
      >
        取消
      </button>
    </div>
    <div id="air-results" ref="results" aria-live="polite">
      <p v-if="!query.trim()" class="air-caption">常用入口</p>
      <p v-else-if="!entries.length" class="air-caption">
        {{ index || failed ? '没有找到相关内容，试试课程简称或其他关键词。' : '正在搜索…' }}
      </p>
      <p v-if="failed" class="air-caption">全站索引暂时无法加载，仍可搜索课程和常用入口。</p>
      <template v-for="entry in entries" :key="entry.href">
        <button
          v-if="entry.format === 'PDF'"
          type="button"
          class="air-row air-search-pdf"
          @click="preview = entry"
        >
          <ReaderIcon name="file" />
          <span class="air-row-copy"
            ><span class="air-row-title">{{ entry.title }}</span
            ><span class="air-note">{{ entry.note }}</span></span
          >
          <span class="air-type">预览 PDF</span>
        </button>
        <HomeRow v-else :entry="entry" />
      </template>
    </div>
    <MaterialPreview
      v-if="preview"
      :file="{ ...preview, format: 'PDF' }"
      modal
      @close="preview = undefined"
    />
  </section>
</template>
