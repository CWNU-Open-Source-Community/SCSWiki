<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ selected?: string; ring?: boolean }>();
const marker = ref<HTMLElement>();
let observer: ResizeObserver;

function slide(animate = false) {
  const bar = marker.value!;
  const group = bar.parentElement!;
  const on = group.querySelector<HTMLElement>('[aria-current], [aria-pressed="true"]');
  const old = bar.hidden ? null : bar.getBoundingClientRect();
  bar.getAnimations().forEach((animation) => animation.cancel());
  if (!on || !group.clientWidth) {
    bar.hidden = true;
    return;
  }
  const frame = group.getBoundingClientRect(),
    box = on.getBoundingClientRect();
  const w = props.ring ? 27 : on.offsetWidth;
  const x = box.left + box.width * 0.5 - frame.left - w * 0.5;
  bar.hidden = false;
  const start = old ? old.left - frame.left : x;
  const transform = (position: number) => 'translateX(' + position + 'px)';
  bar.style.width = w + 'px';
  bar.style.transform = transform(x);
  if (
    !animate ||
    !old?.width ||
    Math.abs(x - start) < 0.2 ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  // Let the leading edge reach the new selection before the trailing edge.
  const right = x > start;
  const midLeft = start + (x - start) * (right ? 0.28 : 0.79);
  const midRight = start + old.width + (x + w - start - old.width) * (right ? 0.79 : 0.28);
  bar.animate(
    [
      { transform: transform(start), width: old.width + 'px' },
      { transform: transform(midLeft), width: midRight - midLeft + 'px', offset: 0.48 },
      { transform: transform(x), width: w + 'px' },
    ],
    { duration: 410, easing: 'cubic-bezier(.25,.64,.28,1)' },
  );
}
watch(
  () => props.selected,
  () => slide(true),
  { flush: 'post' },
);
onMounted(() => {
  observer = new ResizeObserver(() => slide());
  observer.observe(marker.value!.parentElement!);
  slide();
});
onBeforeUnmount(() => observer.disconnect());
</script>
<template>
  <span ref="marker" :class="ring ? 'air-ring' : 'air-sweep'" aria-hidden="true" hidden />
</template>
