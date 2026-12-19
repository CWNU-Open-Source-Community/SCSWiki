<script setup lang="ts">
import { withBase } from 'vitepress';
import type { Entry } from './catalog';

defineProps<{ entry: Entry }>();
</script>
<template>
  <a
    class="air-row"
    :class="{ 'is-local': entry.href.startsWith('#') }"
    :href="withBase(entry.href)"
    :target="entry.format === 'PDF' || entry.href.startsWith('https://') ? '_blank' : undefined"
    :download="entry.format === 'ZIP' || undefined"
    rel="noopener"
  >
    <span class="air-row-copy">
      <span class="air-row-title">{{ entry.title }}</span>
      <span v-if="entry.note" class="air-note">{{ entry.note }}</span>
    </span>
    <span v-if="entry.format" class="air-type">{{ entry.format }}</span>
    <svg class="line" aria-hidden="true">
      <use :href="entry.href.startsWith('#') ? '#air-right' : '#air-out'" />
    </svg>
  </a>
</template>
