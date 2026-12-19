<script setup lang="ts">
import { computed, ref } from 'vue';
import ReaderIcon from './ReaderIcon.vue';

const props = defineProps<{ items: Record<string, number> }>();
const checked = ref<string[]>([]);
const count = computed(() => checked.value.reduce((n, item) => n + props.items[item], 0));
</script>

<template>
  <section class="packing" aria-label="卧具核对清单">
    <div class="packing-head">
      <span><slot /></span>
      <output aria-live="polite">{{ count ? '已核对 ' + count + ' 件' : '' }}</output>
      <button type="button" v-if="count" @click="checked = []">重置</button>
    </div>
    <div class="packing-items">
      <label v-for="(quantity, item) in items" :key="item">
        <input type="checkbox" v-model="checked" :value="item" />
        <ReaderIcon name="check" />
        {{ item }}
        <span>{{ quantity }} 件</span>
      </label>
    </div>
  </section>
</template>

<style scoped>
.packing {
  margin: 4px 0 16px;
  font-variant-numeric: tabular-nums;
}
.packing-head,
.packing-items label {
  display: flex;
  align-items: center;
  gap: 10px;
}
.packing-head {
  min-height: 38px;
  flex-wrap: wrap;
  color: var(--inside-muted);
  font-size: 15px;
}
.packing-head output {
  margin-left: auto;
  font-size: 14px;
}
.packing-head button {
  font-size: 14px;
  color: var(--inside-accent);
  min-height: 38px;
}
.packing-items {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 265px), 1fr));
  column-gap: clamp(24px, 4vw, 56px);
  margin-top: 3px;
}
.packing-items label {
  cursor: pointer;
  position: relative;
  min-height: 48px;
  border-top: 1px solid var(--inside-line);
  font-size: 16px;
}
.packing-items label:hover {
  color: var(--inside-accent);
}
.packing-items span {
  color: var(--inside-muted);
  font-size: 15px;
  margin-left: auto;
}
.packing-items input {
  appearance: none;
  cursor: pointer;
  margin: 0;
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1.5px solid color-mix(in srgb, var(--inside-muted) 65%, transparent);
}
.packing-items input:focus-visible {
  outline: 2px solid var(--inside-accent);
  outline-offset: 3px;
}
.packing-items input:checked {
  border-color: var(--inside-accent);
  background: var(--inside-accent);
}
.packing-items svg {
  position: absolute;
  left: 3px;
  pointer-events: none;
  color: var(--inside-paper);
  width: 14px;
  stroke-width: 2.6;
  transform: scale(0);
}
.packing-items input:checked + svg {
  transform: scale(1);
}
@media (prefers-reduced-motion: no-preference) {
  .packing-items svg {
    transition: transform 0.28s var(--spring);
  }
  .packing-items input {
    transition:
      background 0.2s,
      border-color 0.2s;
  }
}
@media (forced-colors: active) {
  .packing-items input {
    appearance: auto;
  }
  .packing-items svg {
    display: none;
  }
}
</style>
