<template>
  <svg
    class="air-symbols"
    width="0"
    height="0"
    aria-hidden="true"
    focusable="false"
    xmlns="http://www.w3.org/2000/svg"
  >
    <symbol id="air-search" viewBox="0 0 24 24">
      <circle cx="10.55" cy="10.55" r="7.5" />
      <path d="m16 16 5.2 5.2" />
    </symbol>
    <symbol id="air-right" viewBox="0 0 24 24"><path d="m9 5 7 7-7 7" /></symbol>
    <symbol id="air-out" viewBox="0 0 24 24"><path d="M5 19 19 5M6.5 5H19v12.5" /></symbol>
    <symbol id="air-back" viewBox="0 0 24 24"><path d="M19 12H4m7 7-7-7 7-7" /></symbol>
    <symbol id="air-restart" viewBox="0 0 24 24">
      <path d="M4 10a8.3 8.3 0 1 1 1.2 7M4 4v6h6" />
    </symbol>
    <symbol
      id="air-download"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M12 4v10.5m0 0-4-4m4 4 4-4M5 19h14" />
    </symbol>
    <symbol
      id="air-app-sliders"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M3.5 6h17M3.5 12h17M3.5 18h17" />
      <circle cx="8.5" cy="6" r="2.1" fill="var(--icon-fill, white)" />
      <circle cx="15.5" cy="12" r="2.1" fill="var(--icon-fill, white)" />
      <circle cx="10.5" cy="18" r="2.1" fill="var(--icon-fill, white)" />
    </symbol>
    <symbol
      id="air-app-paper"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path
        d="M6.5 3.5h7.3l4.7 4.7v11.3a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 19.5V5a1.5 1.5 0 0 1 1.5-1.5Z"
      />
      <path d="M13.5 3.7V8h4.3" />
      <path d="M8.5 12.5h7M8.5 16h5" />
    </symbol>
    <symbol
      id="air-app-spark"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path
        d="M19.5 12.4a7.3 7.3 0 0 1-7.3 7.3c-1.35 0-2.62-.37-3.7-1.01L4.5 19.7l1.05-3.82A7.3 7.3 0 0 1 12.2 5.1c.58 0 1.15.07 1.7.2"
      />
      <path d="m17.8 3.2.72 1.98 1.98.72-1.98.72-.72 1.98-.72-1.98-1.98-.72 1.98-.72.72-1.98Z" />
      <path d="M9.2 12.2h4.6M9.2 15.2h2.8" />
    </symbol>

    <symbol
      id="air-books"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.45"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path
        fill="currentColor"
        fill-opacity=".1"
        d="M2.55 8.65v16.7a1.16 1.16 0 0 0 1.33 1.15c4.45-.63 8.48-.49 12.12 1.2 3.64-1.69 7.67-1.83 12.12-1.2a1.16 1.16 0 0 0 1.33-1.15V8.65"
      />
      <path
        fill="var(--icon-fill, white)"
        d="M16 7.62A15.12 15.12 0 0 0 5.94 5.38c-.64.08-1.09.61-1.09 1.24v16.62c4.47-.52 7.67.4 11.15 2.61 3.48-2.21 6.68-3.13 11.15-2.61V6.62c0-.63-.45-1.16-1.09-1.24A15.12 15.12 0 0 0 16 7.62Z"
      />
      <path d="M16 7.65v18.2" />
      <path
        stroke-width="1.2"
        stroke-opacity=".64"
        d="M8.1 10a11 11 0 0 1 4.52 1.05M8.1 13.55a11 11 0 0 1 4.52 1.05M8.1 17.1c1 0 1.93.14 2.76.39"
      />
      <path
        d="M19.8 6.44v8.47l2.05-1.65 2.05 1.65V5.62a13 13 0 0 0-4.1.82Z"
        stroke-width="1.1"
        fill="currentColor"
        fill-opacity=".24"
      />
    </symbol>
    <symbol
      id="air-list"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.45"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <rect x="3.55" y="5.5" width="22.85" height="21.9" rx="4.05" fill="var(--icon-fill, white)" />
      <path
        d="M3.6 12.36V9.5a4 4 0 0 1 4-4h14.8a4 4 0 0 1 4 4v2.86Z"
        stroke="none"
        fill="currentColor"
        fill-opacity=".12"
      />
      <path d="M9.45 3.05v4.81m11.05-4.81v4.81M3.86 12h22.3" />
      <path
        d="M8.4 16.85h.34m4.33 0h.34M8.4 21.32h.34m4.33 0h.34"
        stroke-width="2.25"
        stroke-opacity=".68"
      />
      <circle cx="23.08" cy="22.88" r="6.45" fill="var(--icon-fill, white)" />
      <path d="m20 22.93 2.07 2.1 4.07-4.35" stroke-width="1.65" />
    </symbol>
    <symbol
      id="air-clock"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.45"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="16" cy="16" r="12.7" fill="var(--icon-fill, white)" />
      <path
        stroke-opacity=".6"
        stroke-width="1.12"
        d="m10.93 7.22.55.95M7.22 10.93l.95.55m-.95 9.59.95-.55m2.76 4.26.55-.95m9.59.95-.55-.95m4.26-2.76-.95-.55m.95-9.59-.95.55m-2.76-4.26-.55.95"
      />
      <path stroke-width="1.35" d="M16 5.98v1.8M5.98 16h1.8M16 26.02v-1.8M26.02 16h-1.8" />
      <path d="m13.7 22.6 3-8.6" stroke-width="1.05" stroke-opacity=".62" />
      <path d="M11.48 13.3 16 16l5.56-4.2" stroke-width="1.7" />
      <circle cx="16" cy="16" r="1.47" stroke="none" fill="currentColor" />
    </symbol>
    <symbol
      id="air-map"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.45"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path
        d="m7.18 14.98 4.52-1.44 8.6 1.95 4.94-1.34a.97.97 0 0 1 1.19.72l3.07 10.68c.13.48-.13.96-.61 1.11l-7.82 2.05-10.06-2.56-7.46 2.03c-.67.18-1.22-.37-1.04-1.03l3.32-11.08c.16-.55.65-.93 1.35-1.09Z"
        fill="var(--icon-fill, white)"
      />
      <path
        d="m11.95 15.95 8.15 1.7.96 10.9-10.06-2.4Z"
        stroke="none"
        fill="currentColor"
        fill-opacity=".13"
      />
      <path d="m11.63 18.94-.62 7.21m9.22-7.21.84 9.61" stroke-width="1.18" stroke-opacity=".74" />
      <path
        d="M9.2 10.15a6.8 6.8 0 1 1 13.6 0c0 4.39-4.36 9.12-6.28 11.04a.75.75 0 0 1-1.04 0C13.56 19.27 9.2 14.54 9.2 10.15Z"
        fill="var(--icon-fill, white)"
      />
      <circle
        cx="16"
        cy="10.1"
        r="2.38"
        fill="currentColor"
        fill-opacity=".15"
        stroke-width="1.35"
      />
    </symbol>
    <symbol
      id="air-switch"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M5.8 13.2v-1.64c0-1.95 1.48-3.41 3.5-3.41h17.95m-4.52-4.51 4.53 4.51-4.53 4.5" />
      <path
        d="M26.2 18.8v1.64c0 1.95-1.48 3.41-3.5 3.41H4.75m4.52 4.51-4.53-4.51 4.53-4.5"
        stroke-opacity=".76"
      />
      <circle cx="5.8" cy="15.93" r="2.68" fill="currentColor" fill-opacity=".12" />
      <circle
        cx="26.2"
        cy="16.07"
        r="2.68"
        fill="currentColor"
        fill-opacity=".12"
        stroke-opacity=".76"
      />
    </symbol>
    <symbol
      id="air-cap"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      stroke-width="1.45"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path
        d="M6.65 14.2v7.14c0 2.07 4.31 4.79 9.01 4.79s9.01-2.72 9.01-4.79V14.2"
        fill="currentColor"
        fill-opacity=".1"
      />
      <path
        d="M6.8 18.54c2.67 2.36 5.65 3.46 8.86 3.46s6.19-1.1 8.86-3.46"
        stroke-opacity=".57"
        stroke-width="1.1"
      />
      <path
        fill="var(--icon-fill, white)"
        d="m2.53 11.02 12.43-5.66c.45-.21.95-.21 1.4 0l12.43 5.66a.78.78 0 0 1 0 1.42L16.36 18.1c-.45.21-.95.21-1.4 0L2.53 12.44a.78.78 0 0 1 0-1.42Z"
      />
      <circle cx="15.66" cy="11.62" r="1.42" fill="currentColor" stroke="none" />
      <path d="m15.66 11.62 12.93 3.93v5.26" stroke-width="1.25" />
      <path
        d="M28.59 20.3c-1.1 0-1.38 1.74-1.55 4.61h3.1c-.17-2.87-.45-4.61-1.55-4.61Z"
        fill="currentColor"
        stroke-width=".72"
      />
    </symbol>
  </svg>
</template>
