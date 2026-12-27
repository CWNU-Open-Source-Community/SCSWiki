<script setup lang="ts">
defineProps<{ name: keyof typeof paths }>();
const paths = {
  pin: 'M19 10c0 4-7 11-7 11S5 14 5 10a7 7 0 0 1 14 0Zm-4.5 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  locate:
    'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v4m0 12v4M2 12h4m12 0h4m-7 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  shrink: 'M9 4v5H4m16 0h-5V4M4 15h5v5m6 0v-5h5',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon: 'M20.5 14.7A9 9 0 0 1 9.3 3.5a9 9 0 1 0 11.2 11.2Z',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7',
  check: 'm4 12 5 5L20 6',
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
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 20a8 8 0 0 1 16 0',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z',
  alert: 'M12 3 2.5 19.5a1 1 0 0 0 .87 1.5h17.26a1 1 0 0 0 .87-1.5L12 3Zm0 6v4.5m0 3.5h.01',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3.5 2',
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
