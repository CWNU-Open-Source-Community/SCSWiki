<script setup lang="ts">
defineProps<{ section: string }>();
</script>
<template>
  <svg
    class="guide-art"
    viewBox="0 0 490 214"
    fill="none"
    stroke="currentColor"
    stroke-width="1.1"
    aria-hidden="true"
  >
    <g v-if="section === 'campus' || section === 'faculty'" stroke-linejoin="round">
      <circle cx="350" cy="94" r="74" fill="currentColor" fill-opacity=".11" stroke="none" />
      <g opacity=".3">
        <path
          v-for="i in 13"
          :key="i"
          :d="'M-35 ' + (202 + i * 6) + 'Q66 ' + (35 + i * 8) + ' 230 146T535 ' + (82 + i * 7)"
        />
      </g>
      <g v-if="section === 'campus'">
        <path
          d="M30 214V167h103v-26h70v-32h15V67l29-32 29 32v42h15v32h70v26h103v47"
          fill="var(--tint)"
        />
        <path
          d="M212 68h70l-35-32-35 32M247 35V15l17 5-17 5M217 76h60m-60 32h60m-74 7h88m-93 25h98m-166 7h235M30 174h104m226 0h104m-425 35h417"
        />
        <circle cx="247" cy="92" r="11" />
        <path d="M247 84v8l6 3" />
        <path
          v-for="i in 4"
          :key="i"
          d="M0 135v-9a5 5 0 0 1 10 0v9z"
          :transform="'translate(' + (195 + i * 19) + ')'"
        />
        <g v-for="side in [1, -1]" :key="side" :transform="'translate(247) scale(' + side + ' 1)'">
          <path
            v-for="i in 5"
            :key="i"
            :transform="'translate(' + (32 + i * 14) + ')'"
            d="M0 154h7v14H0zM0 200v-16a4 4 0 0 1 8 0v16z"
          />
          <path
            v-for="i in 6"
            :key="i"
            :transform="'translate(' + (111 + i * 14) + ')'"
            d="M0 200v-15a4 4 0 0 1 8 0v15z"
          />
        </g>
        <path
          d="M224 207v-30a23 23 0 0 1 46 0v30m-40 0v-30a17 17 0 0 1 34 0v30M31 204h190m52 0h191"
        />
      </g>
      <g v-else transform="translate(78,0)">
        <path d="M10 106 180 24l170 82ZM18 107v10h324v-10M18 210h324v-10H18z" fill="var(--tint)" />
        <path
          v-for="i in 8"
          :key="i"
          :transform="'translate(' + (i * 39 - 10) + ')'"
          d="M0 118h26v6H0zM4 125h18v70H4Zm6 0v70m6-70v70M0 195h26v5H0Z"
          fill="var(--tint)"
        />
        <path
          v-for="i in 6"
          :key="i"
          :d="'M' + (15 + i * 16) + ' 102 180 ' + (28 + i * 7) + ' ' + (345 - i * 16) + ' 102Z'"
          opacity=".8"
        />
      </g>
    </g>
    <g v-else-if="section === 'services'" transform="translate(235 38) rotate(-10)">
      <g v-for="i in 10" :key="i" :transform="'translate(' + -i * 10 + ' ' + i * 6 + ')'">
        <path d="M0 0h153l32 32v95H0Z" fill="var(--tint)" />
        <path d="M153 0v32h32M23 28h58M23 52h139M23 66h139M23 80h110" />
        <path d="M114 103q18-42 11 0l17-12q-5 15 23 5" stroke-width="1.5" />
      </g>
    </g>
    <g v-else-if="section === 'career'">
      <circle cx="308" cy="94" r="72" fill="currentColor" fill-opacity=".11" stroke="none" />
      <path
        v-for="i in 19"
        :key="i"
        :transform="'translate(' + -i * 5 + ' ' + -i * 2 + ')'"
        d="M148 250v-28h49v-32h49v-32h49v-32h49V94h49V62h49"
        fill="var(--tint)"
      />
      <path d="M53 170Q99 68 242 59" stroke-dasharray="4 6" />
      <path d="m231 55 87-31-42 56-11-20-23 10 12-14zM265 60l53-36-64 32" fill="var(--tint)" />
    </g>
    <g v-else-if="section === 'research'" transform="rotate(-21 260 104)">
      <ellipse
        v-for="i in 18"
        :key="i"
        cx="260"
        cy="105"
        rx="155"
        :ry="i * 2 + 39"
        :transform="'rotate(' + (i * 3 - 20) + ' 260 105)'"
        opacity=".66"
      />
      <ellipse
        v-for="i in 8"
        :key="i"
        cx="260"
        cy="105"
        rx="133"
        ry="50"
        :transform="'rotate(' + (i * 3 - 75) + ' 260 105)'"
        opacity=".66"
      />
      <circle cx="260" cy="105" r="29" fill="currentColor" />
      <circle cx="122" cy="106" r="9" fill="var(--tint)" />
      <circle cx="368" cy="90" r="8" fill="currentColor" />
    </g>
    <g v-else transform="rotate(-13 260 110)">
      <path
        v-for="i in 29"
        :key="i"
        :d="
          'M260 110C120 ' +
          (-100 + i * 4) +
          ' 55 ' +
          (310 - i * 4) +
          ' 260 110S465 ' +
          (310 - i * 4) +
          ' 260 110Z'
        "
      />
    </g>
  </svg>
</template>
