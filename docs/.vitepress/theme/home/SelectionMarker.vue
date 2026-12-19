<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { advanceLens, type Lens, type LensTarget } from './glass';

const props = defineProps<{ selected?: string; ring?: boolean }>();
const marker = ref<HTMLElement>();
const lens: Lens = { center: 0, width: 0, velocity: 0, widthVelocity: 0 };
let target: LensTarget;
let observer: ResizeObserver;
let labels: { element: HTMLElement; center: number }[] = [];
let reduced: MediaQueryList;
let frame = 0,
  previous = 0;

function draw() {
  const bar = marker.value!;
  // Compress at speed and rise slightly as the ends spring back together.
  const speed = Math.tanh(lens.velocity / (lens.width * 6));
  const change = Math.tanh(lens.widthVelocity / (lens.width * 4));
  const height = 1 - 0.115 * Math.abs(speed) - 0.085 * change;
  bar.style.width = lens.width + 'px';
  bar.style.transform =
    'translate3d(' + (lens.center - lens.width / 2) + 'px,0,0) scaleY(' + height + ')';
  bar.style.setProperty('--glide', String(speed));
  // Keep the falloff continuous as the lens crosses adjacent labels.
  for (const { element, center } of labels) {
    const radius = (center - lens.center) / (0.64 * lens.width);
    const focus = Math.max(0, 1 - radius ** 2) ** 2;
    const zoom = (props.ring ? 0.18 : 0.09) * Math.abs(speed) * focus;
    if (zoom > 0.001) element.style.setProperty('--lens-zoom', 'scale(' + (1 + zoom) + ')');
    else element.style.removeProperty('--lens-zoom');
  }
}

function settle() {
  cancelAnimationFrame(frame);
  frame = 0;
  const bar = marker.value!;
  delete bar.dataset.moving;
  for (const { element } of labels) element.style.removeProperty('--lens-zoom');
  labels = [];
  if (bar.hidden) return;
  Object.assign(lens, target, { velocity: 0, widthVelocity: 0 });
  draw();
}

function tick(time: number) {
  const elapsed = Math.max(0, (time - previous) / 1000);
  previous = time;
  if (elapsed > 0.25 || reduced.matches || advanceLens(lens, target, elapsed)) {
    settle();
    return;
  }
  draw();
  frame = requestAnimationFrame(tick);
}

function slide(animate = false) {
  const bar = marker.value!;
  const group = bar.parentElement!;
  const on = group.querySelector<HTMLElement>('[aria-current], [aria-pressed="true"]');
  if (!on || !group.clientWidth || !on.offsetWidth) {
    bar.hidden = true;
    settle();
    return;
  }
  const box = on.getBoundingClientRect();
  const origin = group.getBoundingClientRect().left + group.clientLeft - group.scrollLeft;
  target = { center: box.left + box.width / 2 - origin, width: props.ring ? 31 : on.offsetWidth };
  const initial = bar.hidden;
  bar.hidden = false;
  // Font loading and responsive layout can change the destination mid-flight.
  if (initial || reduced.matches || (!animate && !frame)) {
    settle();
    return;
  }
  // WebKit accepts an SVG backdrop URL without displacing the pixels. In
  // that case magnify the content under the lens. Read layouts only here.
  if (
    CSS.supports('-webkit-backdrop-filter', 'blur(0)') ||
    !document.querySelector('.glass-optics')
  ) {
    labels = Array.from(group.querySelectorAll<HTMLElement>('button,a'), (element) => ({
      element,
      center: element.offsetLeft + element.offsetWidth / 2,
    }));
  }
  if (!frame) {
    previous = performance.now();
    bar.dataset.moving = '';
    frame = requestAnimationFrame(tick);
  }
}
watch(
  () => props.selected,
  () => slide(true),
  { flush: 'post' },
);
onMounted(() => {
  reduced = matchMedia('(prefers-reduced-motion: reduce)');
  reduced.addEventListener('change', settle);
  observer = new ResizeObserver(() => slide());
  const group = marker.value!.parentElement!;
  observer.observe(group);
  group.querySelectorAll('button,a').forEach((el) => observer.observe(el));
  slide();
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  observer.disconnect();
  reduced.removeEventListener('change', settle);
});
</script>
<template>
  <span
    ref="marker"
    class="liquid-lens"
    :class="ring ? 'air-ring' : 'air-sweep'"
    aria-hidden="true"
    hidden
    ><span class="liquid-glass"
  /></span>
</template>
