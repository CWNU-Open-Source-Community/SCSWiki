<script setup lang="ts">
import { computed } from 'vue';
import { covers } from './covers';
import type { CourseId } from './catalog';

const props = defineProps<{ course: CourseId }>();
const motif = computed(() => covers[props.course][4]);
const nodes = Array.from({ length: 14 }, (_, i) => {
  const t = (i * Math.PI) / 7;
  return [90 + 78 * Math.sin(t), 90 + 78 * Math.cos(t)];
});
const branches = Array.from({ length: 31 }, (_, i) => {
  const level = Math.floor(Math.log2(i + 1)),
    n = 2 ** level;
  return [10 + 160 * ((i + 1.5 - n) / n), 20 + level * 35];
});
</script>

<template>
  <svg
    viewBox="0 0 180 180"
    class="cover-art"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    stroke-width=".92"
  >
    <g v-if="motif === 'torus'" transform="rotate(-34 90 90)">
      <ellipse
        v-for="i in 66"
        :key="i"
        :cx="90 + 56 * Math.cos((i * Math.PI) / 33)"
        :cy="90 + 34 * Math.sin((i * Math.PI) / 33)"
        rx="23"
        ry="29"
        :transform="
          'rotate(' +
          (i * 180) / 33 +
          ' ' +
          (90 + 56 * Math.cos((i * Math.PI) / 33)) +
          ' ' +
          (90 + 34 * Math.sin((i * Math.PI) / 33)) +
          ')'
        "
        :opacity="0.64 + 0.32 * Math.sin((i * Math.PI) / 33)"
      />
    </g>
    <g v-else-if="motif === 'code'" transform="translate(18 6) rotate(-14 90 90)">
      <path
        v-for="i in 22"
        :key="i"
        d="M145 44a64 64 0 1 0 0 92l-22-22a33 33 0 1 1 0-48Z"
        :transform="'translate(' + -1.1 * i + ' ' + 0.92 * i + ')'"
        :fill="i === 22 ? 'var(--cover)' : 'none'"
      />
      <path
        d="M120 64a64 64 0 1 0 0 92l-22-22a33 33 0 1 1 0-48Z"
        fill="currentColor"
        opacity=".65"
      />
    </g>
    <g v-else-if="motif === 'network' || motif === 'globe'" transform="rotate(-26 90 90)">
      <circle cx="90" cy="90" r="68" />
      <ellipse v-for="i in 9" :key="i" cx="90" cy="90" :rx="68 * Math.sin(i * 0.154)" ry="68" />
      <ellipse
        v-for="i in 11"
        :key="i"
        cx="90"
        :cy="90 + 64 * Math.cos((i * Math.PI) / 12)"
        :rx="68 * Math.sin((i * Math.PI) / 12)"
        :ry="16 * Math.sin((i * Math.PI) / 12)"
      />
      <g v-if="motif === 'network'" stroke-width="1.2">
        <ellipse cx="90" cy="90" rx="94" ry="30" transform="rotate(4 90 90)" />
        <ellipse cx="90" cy="90" rx="95" ry="32" transform="rotate(86 90 90)" />
        <circle
          v-for="([x, y], i) in [
            [7, 70],
            [72, 8],
            [162, 74],
            [102, 133],
            [54, 106],
            [170, 112],
          ]"
          :key="i"
          :cx="x"
          :cy="y"
          r="4.3"
          fill="currentColor"
          stroke="var(--cover)"
          stroke-width="1.4"
        />
      </g>
    </g>
    <g v-else-if="motif === 'space'">
      <g v-for="i in 13" :key="i" :transform="'translate(0 ' + (i * 6 - 42) + ')'">
        <path d="M90 50 160 90 90 130 20 90Z" />
        <path
          v-for="j in [0, 1, 2, 3, 4]"
          :key="j"
          :d="
            'M' +
            (20 + j * 35) +
            ' ' +
            (90 - 20 * Math.min(4 - j, j)) +
            'v' +
            40 * Math.min(4 - j, j)
          "
          opacity=".52"
        />
      </g>
      <path d="M20 54v78m140-78v78M90 14v156" stroke-width="1.6" />
    </g>
    <g v-else-if="motif === 'database' || motif === 'layers'">
      <g v-for="i in 4" :key="i" :transform="'translate(0 ' + (i * 29 - 73) + ')'">
        <template v-if="motif === 'database'">
          <path d="M26 77v21a64 25 0 0 0 128 0V77" fill="var(--cover)" />
          <ellipse
            v-for="j in 5"
            :key="j"
            cx="90"
            :cy="91 - j * 3"
            rx="64"
            ry="25"
            fill="var(--cover)"
          />
          <ellipse cx="90" cy="76" rx="51" ry="19" />
        </template>
        <path
          v-else
          v-for="j in 6"
          :key="'plate' + j"
          d="m13 91 77-39 77 39-77 38z"
          :transform="'translate(0 ' + -j * 2 + ')'"
          fill="var(--cover)"
        />
      </g>
    </g>
    <g v-else-if="motif === 'chip'" transform="rotate(-26 90 90)">
      <rect
        v-for="i in 8"
        :key="i"
        :x="35 + i * 4"
        :y="35 + i * 4"
        :width="110 - 8 * i"
        :height="110 - 8 * i"
        :rx="8 - i * 0.6"
      />
      <g v-for="j in 4" :key="j" :transform="'rotate(' + j * 90 + ' 90 90)'">
        <path
          v-for="i in 16"
          :key="i"
          :d="'M' + (39 + 6 * i) + ' 39v-15l' + (i - 8.5) * 1.9 + ' -12v-9'"
        />
        <circle v-for="i in 8" :key="i" :cx="48 + i * 9" cy="28" r="1.55" fill="currentColor" />
      </g>
      <path v-for="i in 6" :key="i" :d="'M68 ' + (68 + i * 6) + 'h45'" stroke-width="2" />
    </g>
    <g v-else-if="motif === 'circuit'" transform="rotate(18 90 90)" stroke-width="1.6">
      <rect x="61" y="61" width="58" height="58" rx="7" />
      <rect x="68" y="68" width="44" height="44" rx="4" />
      <circle cx="76" cy="76" r="2" fill="currentColor" />
      <g v-for="i in 4" :key="i" :transform="'rotate(' + i * 90 + ' 90 90)'">
        <path
          d="M70 61V48L57 35V20M78 61V35M86 61V46L96 36V10M94 61V49L114 29V17M102 61V51L122 31H144M110 61V53L125 38H133"
        />
        <circle
          v-for="([x, y], j) in [
            [57, 17],
            [78, 32],
            [96, 7],
            [114, 14],
            [147, 31],
            [136, 38],
          ]"
          :key="j"
          :cx="x"
          :cy="y"
          r="3"
        />
      </g>
    </g>
    <g v-else-if="motif === 'graph'">
      <g v-for="([x, y], i) in nodes" :key="i">
        <path
          v-for="([a, b], j) in nodes.slice(i + 1)"
          :key="j"
          :d="'M' + x + ' ' + y + 'L' + a + ' ' + b"
          opacity=".65"
        />
        <circle :cx="x" :cy="y" r="3.6" fill="currentColor" />
      </g>
    </g>
    <g v-else-if="motif === 'atom'" transform="rotate(-22 90 90)">
      <ellipse
        v-for="i in 15"
        :key="i"
        cx="90"
        cy="90"
        rx="83"
        ry="32"
        :transform="'rotate(' + (Math.floor(i / 5) * 60 + (i % 5) * 3) + ' 90 90)'"
      />
      <circle cx="90" cy="90" r="11" fill="currentColor" />
      <circle cx="36" cy="66" r="6" fill="currentColor" />
    </g>
    <g v-else-if="motif === 'tree'">
      <g v-for="([x, y], i) in branches" :key="i">
        <path v-if="i" :d="'M' + x + ' ' + y + 'L' + branches[(i - 1) >> 1].join(' ')" />
        <circle :cx="x" :cy="y" :r="i < 7 ? 7 : 3.5" fill="currentColor" />
      </g>
    </g>
    <g v-else-if="motif === 'web' || motif === 'grid'">
      <rect
        v-for="i in 28"
        :key="i"
        :x="20 + 1.6 * i"
        :y="20 + 1.6 * i"
        :width="140 - i * 3.2"
        :height="140 - i * 3.2"
        :rx="motif === 'web' ? 18 : 2"
        :transform="'rotate(' + (i * 3 - 16) + ' 90 90)'"
      />
    </g>
    <g v-else-if="motif === 'pages'">
      <path
        v-for="i in 22"
        :key="i"
        :d="
          'M85 159Q62 ' +
          (123 - i) +
          ' 16 ' +
          (128 - i * 1.7) +
          'V' +
          (53 - i * 1.8) +
          'Q62 ' +
          (46 - i * 1.4) +
          ' 85 75Q122 ' +
          (41 - i * 1.2) +
          ' 170 ' +
          (60 - i * 2) +
          'V' +
          (133 - i * 2) +
          'Q142 ' +
          (117 - i) +
          ' 85 159Z'
        "
      />
    </g>
    <g v-else transform="rotate(-17 90 90)">
      <path
        v-for="i in 30"
        :key="i"
        :d="
          motif === 'bell'
            ? 'M0 ' +
              (110 + i * 1.6) +
              'C58 ' +
              (110 + i * 1.6) +
              ' 51 ' +
              (9 + i * 2) +
              ' 90 ' +
              (9 + i * 2) +
              'S120 ' +
              (110 + i * 1.6) +
              ' 180 ' +
              (110 + i * 1.6)
            : 'M0 ' + (60 + i * 3) + 'Q44 ' + (153 - i * 4) + ' 90 93T180 ' + (55 + 2 * i)
        "
      />
    </g>
  </svg>
</template>
