<script setup lang="ts">
import { ref, watch } from 'vue';
import { withBase } from 'vitepress';
import type { EventInfo } from '../../events';

const props = defineProps<{ event: EventInfo; eager?: boolean }>();
const failed = ref(false);
watch(
  () => props.event.artwork?.src,
  () => {
    failed.value = false;
  },
);
</script>

<template>
  <div class="event-artwork" :data-surface="event.artwork?.surface ?? 'light'">
    <img
      v-if="event.artwork?.src && !failed"
      :src="withBase(event.artwork.src)"
      :alt="event.artwork.alt"
      :loading="eager ? 'eager' : 'lazy'"
      decoding="async"
      width="720"
      height="280"
      @error="failed = true"
    />
    <div
      v-else
      class="event-artwork-fallback"
      role="img"
      :aria-label="failed ? '图片暂不可用，显示主题图示' : (event.artwork?.alt ?? event.eyebrow)"
    >
      <svg
        viewBox="0 0 64 64"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <template v-if="event.artwork?.symbol === 'book'">
          <path
            d="M32 17C22 11 12 11 7 13v37c8-2 16-1 25 4 9-5 17-6 25-4V13c-5-2-15-2-25 4Z M32 17v37"
          />
          <path d="M14 22c4 0 8 1 11 3m-11 7c4 0 8 1 11 3m14-10c3-2 7-3 11-3m-11 13c3-2 7-3 11-3" />
        </template>
        <template v-else-if="event.artwork?.symbol === 'data'">
          <path d="M10 49h46M16 41V29m16 12V17m16 24V9M12 20l17-9 16-5" />
          <circle cx="16" cy="49" r="3" />
          <circle cx="32" cy="49" r="3" />
          <circle cx="48" cy="49" r="3" />
        </template>
        <template v-else-if="event.artwork?.symbol === 'project'">
          <rect x="8" y="12" width="48" height="35" rx="5" />
          <path d="M8 22h48M21 55h22M32 47v8m-8-28-5 6 5 6m16-12 5 6-5 6" />
        </template>
        <template v-else>
          <path d="M23 19 9 32l14 13m18-26 14 13-14 13m-6-33-6 40" />
        </template>
      </svg>
    </div>
  </div>
</template>

<style scoped>
.event-artwork {
  display: grid;
  place-items: center;
  min-width: 0;
  width: 100%;
  aspect-ratio: 1.65;
  padding: 8%;
  border-radius: 14px;
  background: linear-gradient(145deg, #f2f4fc, #e7ebf7);
  color: #4654a7;
  overflow: hidden;
  isolation: isolate;
}

.event-artwork[data-surface='dark'] {
  background: linear-gradient(145deg, #333d63, #222a4a);
  color: #fff;
}

.event-artwork img {
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  object-fit: contain;
  filter: grayscale(1);
  mix-blend-mode: luminosity;
}

.event-artwork-fallback {
  display: grid;
  place-items: center;
  width: 40%;
}

.event-artwork-fallback svg {
  width: 100%;
}
</style>
