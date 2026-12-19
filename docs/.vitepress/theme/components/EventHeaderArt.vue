<template>
  <svg
    class="events-illustration"
    viewBox="0 0 320 146"
    fill="none"
    stroke="currentColor"
    stroke-linejoin="round"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <g stroke-width=".8" opacity=".28">
      <path
        v-for="n in 11"
        :key="n"
        :d="'M-10 ' + (90 + n * 5) + 'Q60 ' + (32 + n * 7) + ' 145 85 T335 ' + (35 + n * 6)"
      />
      <circle cx="160" cy="75" r="64" stroke-dasharray="2 4" />
    </g>
    <ellipse cx="160" cy="123" rx="61" ry="6" stroke="none" fill="currentColor" opacity=".09" />
    <g stroke-width="1.4">
      <g v-for="side in [-1, 1]" :key="side" :transform="'translate(160) scale(' + side + ' 1)'">
        <path d="M31 38h23c0 21-9 32-33 35l5-6c14-4 20-8 21-23H30z" fill="var(--inside-paper)" />
        <path d="M30 41h20c-1 16-9 24-25 29" stroke-width=".7" />
      </g>
      <path d="M136 111h48l9 7v5h-66v-5z" fill="var(--inside-soft)" />
      <path d="M127 118h66M136 112v-5h48v5" />
      <path
        d="M126 31c2 32 9 43 24 52 7 4 4 19-8 24h36c-12-5-15-20-8-24 15-9 22-20 24-52Z"
        fill="var(--inside-paper)"
      />
      <path d="M160 31v76m-12-23h24m-22 5h20" stroke-width=".9" />
      <g
        v-for="i in 9"
        :key="i"
        :transform="'translate(160) scale(' + (i - 5) / 5 + ' 1)'"
        stroke-width=".7"
        opacity=".72"
      >
        <path d="M34 31C32 63 25 74 10 83C3 87 6 102 18 107" vector-effect="non-scaling-stroke" />
      </g>
      <path d="M123 27a37 5 0 0 0 74 0v5a37 5 0 0 1-74 0z" fill="var(--inside-soft)" />
      <ellipse cx="160" cy="27" rx="37" ry="5" fill="var(--inside-paper)" />
      <circle cx="160" cy="55" r="14" fill="var(--inside-paper)" />
      <path d="m156 51-5 4 5 4m8-8 5 4-5 4m-3-6-2 8" stroke-width="1.5" />
      <path d="M83 43v10m-5-5h10m158 39v10m-5-5h10m-28-68v6m-3-3h6m-142 80v6m-3-3h6" />
      <circle cx="67" cy="82" r="3" fill="var(--inside-paper)" />
      <circle cx="249" cy="57" r="3" fill="currentColor" />
    </g>
  </svg>
</template>
