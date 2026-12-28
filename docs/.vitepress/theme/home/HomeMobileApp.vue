<script setup lang="ts">
import {
  getMobileAppBandQr,
  MOBILE_APP_ARM64_APK_URL,
  MOBILE_APP_ARM64_FILENAME,
  MOBILE_APP_ARM64_SIZE_LABEL,
  MOBILE_APP_FEATURES,
  MOBILE_APP_SECTION_ID,
  MOBILE_APP_UNIVERSAL_APK_URL,
  MOBILE_APP_UNIVERSAL_FILENAME,
  MOBILE_APP_UNIVERSAL_SIZE_LABEL,
  MOBILE_APP_VERSION,
} from './mobile-app';

const bandQr = getMobileAppBandQr();

const iconHrefById = {
  personalized: '#air-app-sliders',
  papers: '#air-app-paper',
  assistant: '#air-app-spark',
} as const;
</script>

<template>
  <section
    :id="MOBILE_APP_SECTION_ID"
    class="air-mobile-app"
    aria-labelledby="scs-mobile-app-heading"
  >
    <div class="air-wrap air-mobile-app__inner">
      <div class="air-mobile-app__intro">
        <h2 id="scs-mobile-app-heading" class="air-mobile-app__title">SCSWiki 手机版</h2>
        <p class="air-mobile-app__subtitle">
          {{ MOBILE_APP_VERSION }} · 云服务器高速直连，免开浏览器随身秒查
        </p>
      </div>

      <ul class="air-mobile-app__features" role="list">
        <li v-for="feature in MOBILE_APP_FEATURES" :key="feature.id" class="air-mobile-app__feat">
          <svg class="air-mobile-app__icon" viewBox="0 0 24 24" aria-hidden="true">
            <use :href="iconHrefById[feature.id]" />
          </svg>
          <div class="air-mobile-app__feat-copy">
            <strong class="air-mobile-app__feat-title">{{ feature.title }}</strong>
            <span class="air-mobile-app__feat-desc">{{ feature.description }}</span>
          </div>
        </li>
      </ul>

      <div class="air-mobile-app__actions">
        <div class="air-mobile-app__downloads">
          <a
            class="air-app-pill air-app-pill--primary air-mobile-app__primary"
            :href="MOBILE_APP_ARM64_APK_URL"
            :download="MOBILE_APP_ARM64_FILENAME"
          >
            <svg class="air-app-pill__icon" viewBox="0 0 24 24" aria-hidden="true">
              <use href="#air-download" />
            </svg>
            <span>极速直连 APK ({{ MOBILE_APP_ARM64_SIZE_LABEL }})</span>
          </a>
          <a
            class="air-mobile-app__fallback"
            :href="MOBILE_APP_UNIVERSAL_APK_URL"
            :download="MOBILE_APP_UNIVERSAL_FILENAME"
          >
            全架构兼容包 {{ MOBILE_APP_UNIVERSAL_SIZE_LABEL }}
          </a>
        </div>

        <div class="air-mobile-app__qr">
          <svg
            class="air-mobile-app__qr-svg"
            :viewBox="bandQr.viewBox"
            shape-rendering="crispEdges"
            role="img"
            aria-label="扫码直连下载 SCSWiki 手机版 APK"
          >
            <rect
              :width="bandQr.viewBoxSize"
              :height="bandQr.viewBoxSize"
              rx="2.5"
              class="air-mobile-app__qr-bg"
            />
            <path :d="bandQr.pathD" class="air-mobile-app__qr-fg" />
          </svg>
          <span class="air-mobile-app__qr-label">扫码直下</span>
        </div>
      </div>
    </div>
  </section>
</template>
