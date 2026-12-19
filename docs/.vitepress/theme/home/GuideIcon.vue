<script setup lang="ts">
defineProps<{ icon?: string }>();
const symbols: Record<string, string> = {
  screen: 'M5 6h22a1 1 0 0 1 1 1v15H4V7a1 1 0 0 1 1-1ZM2 25h28M9 11l4 4-4 4m7 0h6',
  bed: 'M3 26V7m0 15h26v4M3 17h26v5M7 17v-6h6a2 2 0 0 1 2 2v4m3 0v-6h7a4 4 0 0 1 4 4v2',
  users:
    'M21 28v-3a7 7 0 0 0-7-7h-4a7 7 0 0 0-7 7v3M17 9a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM21 5a5 5 0 0 1 0 9m2 4q6 1 6 9',
  chat: 'M5 23a12 12 0 1 1 7 4l-8 2zM10 15h.4m5.4 0h.4m5.4 0h.4',
  campus: 'M2 12 16 4l14 8H2Zm3 12h22M3 28h26M7 12v12m6-12v12m6-12v12m6-12v12',
  wallet: 'M4 10L23 4v6M7 10h20v16H7a3 3 0 0 1-3-3V11m23 4h-6a3 3 0 0 0 0 6h6M22 18h.8',
  award: 'M24 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM11 19 8 29l8-4 8 4-3-10m-8-7 2 2 4-4',
  branch:
    'M10 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6Zm0 20a3 3 0 1 0 0-6 3 3 0 1 0 0 6ZM24 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM10 9v14m14-11c0 7-14 3-14 11',
  code: 'm10 9-7 7 7 7M22 9l7 7-7 7M19 4l-6 24',
  book: 'M16 8Q10 4 3 6v20q7-2 13 1 6-3 13-1V6Q22 4 16 8v19m5-16 4-1m-4 6 4-1',
  brief: 'M3 10h26v16H3zM11 10V6h10v4M3 14q13 9 26 0M14 18h4v3h-4z',
  heart: 'M16 27S3 19 3 11a7 7 0 0 1 13-3 7 7 0 0 1 13 3c0 8-13 16-13 16Z',
};
</script>
<template>
  <svg
    class="guide-icon"
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path v-if="icon && symbols[icon]" :d="symbols[icon]" />
    <use v-else :href="'#air-' + icon" />
  </svg>
</template>
