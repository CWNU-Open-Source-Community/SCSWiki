<script setup lang="ts">
defineProps<{ name: keyof typeof paths }>();
const paths = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  close: 'm6 6 12 12M6 18 18 6',
  prev: 'm15 5-7 7 7 7',
  next: 'm9 5 7 7-7 7',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  open: 'M6 18 18 6H8m10 0v10',
  external: 'M14 4h6v6m0-6L10 14M9 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3',
  file: 'M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10z M13 3v7h7M8 14h8M8 17h6',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  view: 'M2 12C6 3 18 3 22 12 18 21 6 21 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5Q16 3 12 6v14',
};
</script>
<template>
  <svg
    viewBox="0 0 24 24"
    width="19"
    height="19"
    fill="none"
    stroke="currentColor"
    stroke-width="1.65"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path :d="paths[name]" />
  </svg>
</template>
