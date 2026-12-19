<script setup lang="ts">
import { computed } from 'vue';
import { withBase } from 'vitepress';
import type { Entry } from './catalog';

const props = defineProps<{ entry: Entry }>();
const topic = computed(() => props.entry.href.startsWith('/guide/'));
</script>
<template>
  <a
    class="air-row"
    :class="{ 'is-local': topic }"
    :href="withBase(entry.href)"
    :target="entry.href.startsWith('https://') ? '_blank' : undefined"
    :download="entry.format === 'ZIP' || undefined"
    rel="noopener"
  >
    <span class="air-row-copy">
      <span class="air-row-title">{{ entry.title }}</span>
      <span v-if="entry.note" class="air-note">{{ entry.note }}</span>
    </span>
    <span v-if="entry.format" class="air-type">{{ entry.format }}</span>
    <svg class="line" aria-hidden="true">
      <use :href="topic ? '#air-right' : '#air-out'" />
    </svg>
  </a>
</template>
