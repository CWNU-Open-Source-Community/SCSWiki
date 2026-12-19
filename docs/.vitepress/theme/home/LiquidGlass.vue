<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

// Two small, shared normal maps. The middle remains optically flat, while the
// rounded rim samples progressively farther into the material behind the button.
function lensMap(width: number) {
  const canvas = document.createElement('canvas');
  const r = 48;
  // A tall displacement along the long, flat edge would repeat the tops
  // and bottoms of characters. Concentrate the effect at the two ends.
  const vertical = width === 2 * r ? 1 : 0.52;
  canvas.width = width;
  canvas.height = 2 * r;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const pixels = ctx.createImageData(width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - Math.max(r, Math.min(width - r, x + 0.5));
      const dy = y + 0.5 - r;
      const distance = Math.hypot(dx, dy);
      // Bend the ray only along the rounded lip. A clear centre leaves glyphs intact.
      const t = Math.max(0, Math.min(0.995, (distance / r - 0.5) * 2));
      const angle = Math.asin(t) - Math.asin(t / 1.46);
      const bend = (126 * Math.tan(angle)) / Math.max(1, distance);
      const offset = (y * width + x) * 4;
      pixels.data[offset] = 128 - dx * bend;
      pixels.data[offset + 1] = 128 - dy * bend * vertical;
      pixels.data[offset + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}
const maps = ref<Record<string, string>>();

// Follow the pointer on the glass surface, never on a page-wide animation loop.
const surfaces =
  '.air-launch,.air-transport button,.air-colors,.air-actions button,.guide-leads a,.shelf-filter,.air-query,.air-groups,.resource-tabs,.events-tabs,.events-view-switch,.VPNav .DocSearch-Button,.VPNav .scs-assistant__toggle,.scs-intro button,.scs-back-to-top';
function light(event: PointerEvent) {
  if (!(event.target instanceof Element)) return;
  const surface = event.target.closest<HTMLElement>(surfaces);
  if (!surface) return;
  const lit = surface.querySelector<HTMLElement>('.liquid-lens') ?? surface;
  const bounds = lit.getBoundingClientRect();
  if (!bounds.width) return;
  const x = Math.round((100 * (event.clientX - bounds.left)) / bounds.width);
  lit.style.setProperty('--light-x', Math.max(0, Math.min(100, x)) + '%');
}
let motion: MediaQueryList;
function updateMotion() {
  if (motion.matches) document.removeEventListener('pointermove', light);
  else document.addEventListener('pointermove', light, { passive: true });
}
onMounted(() => {
  motion = matchMedia(
    '(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (pointer: coarse)',
  );
  motion.addEventListener('change', updateMotion);
  updateMotion();
  if (!CSS.supports('backdrop-filter', 'url("#scs-lens-round")')) return;
  const round = lensMap(96);
  if (round) maps.value = { round, pill: lensMap(288) };
});
onBeforeUnmount(() => {
  motion.removeEventListener('change', updateMotion);
  document.removeEventListener('pointermove', light);
});
</script>

<template>
  <svg
    v-if="maps"
    width="0"
    height="0"
    aria-hidden="true"
    focusable="false"
    class="glass-optics"
    style="position: absolute; pointer-events: none"
  >
    <defs>
      <filter
        v-for="(src, shape) in maps"
        :key="shape"
        :id="'scs-lens-' + shape"
        x="0%"
        y="0%"
        width="100%"
        height="100%"
        color-interpolation-filters="sRGB"
      >
        <!-- Use the filter region. Percentages would resolve against the zero-size SVG. -->
        <feImage :href="src" preserveAspectRatio="none" result="rim" />
        <feDisplacementMap
          in="SourceGraphic"
          in2="rim"
          result="refraction"
          :scale="shape === 'round' ? 20 : 34"
          xChannelSelector="R"
          yChannelSelector="G"
        />
        <feGaussianBlur in="refraction" stdDeviation=".37" />
      </filter>
    </defs>
  </svg>
</template>
