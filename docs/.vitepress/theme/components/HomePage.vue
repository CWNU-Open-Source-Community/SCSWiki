<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { getScrollOffset, useData, withBase } from 'vitepress';
import { sectionHref, shortcuts } from '../../site-map';
import { allSections } from '../home/catalog';
import { mountKlein, type Tone } from '../home/klein';
import { playIntro } from '../home/channel';
import {
  MOBILE_APP_ARM64_APK_URL,
  MOBILE_APP_ARM64_FILENAME,
  MOBILE_APP_ARM64_SIZE_LABEL,
  MOBILE_APP_SECTION_ID,
} from '../home/mobile-app';
import HomeAppQrDialog from '../home/HomeAppQrDialog.vue';
import HomeIcons from '../home/HomeIcons.vue';
import HomeBrowse from '../home/HomeBrowse.vue';
import HomeContributors from '../home/HomeContributors.vue';
import HomeMobileApp from '../home/HomeMobileApp.vue';
import SiteHeader from './SiteHeader.vue';
import SectionFooter from '../home/SectionFooter.vue';
import SelectionMarker from '../home/SelectionMarker.vue';

const root = ref<HTMLElement>();
const { page, hash } = useData();
const header = ref<InstanceType<typeof SiteHeader>>();
const canvas = ref<HTMLCanvasElement>();
const toggle = ref<HTMLButtonElement>();
const reset = ref<HTMLButtonElement>();
const colors = { silver: '银灰', graphite: '石墨', lilac: '雾紫' };
const tone = ref<Tone>('silver');
const searchOpen = ref(false);
const qrDialogOpen = ref(false);
const qrDialogId = `scs-home-qr-dialog-${useId()}`;
const section = computed(() =>
  allSections.find((item) => item.id === page.value.params?.sectionId),
);
const courseId = computed<string | undefined>(() => page.value.params?.courseId);
const atHome = computed(() => !section.value && !searchOpen.value);
let surface: ReturnType<typeof mountKlein>;
let stopIntro: ReturnType<typeof playIntro>;

function setTone(key: Tone) {
  if (tone.value === key) return;
  tone.value = key;
  surface?.setTone(key);
}
function intro(replay = false) {
  stopIntro?.();
  stopIntro = playIntro(root.value!, replay);
}
function scrollToMobileApp(smooth = false) {
  if (!atHome.value || typeof window === 'undefined') return;
  void nextTick(() => {
    requestAnimationFrame(() => {
      const target = document.getElementById(MOBILE_APP_SECTION_ID);
      if (!target) return;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      const top = Math.max(
        0,
        window.scrollY + target.getBoundingClientRect().top - getScrollOffset(),
      );
      const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top, behavior: smooth && !reduceMotion ? 'smooth' : 'auto' });
      if (location.hash !== `#${MOBILE_APP_SECTION_ID}`) {
        history.replaceState(history.state, '', `#${MOBILE_APP_SECTION_ID}`);
      }
    });
  });
}

watch(atHome, (value) => surface?.setActive(value), { flush: 'post' });
watch(
  [atHome, hash],
  ([homeActive, currentHash]) => {
    if (!homeActive || typeof window === 'undefined') return;
    if (
      currentHash === `#${MOBILE_APP_SECTION_ID}` ||
      location.hash === `#${MOBILE_APP_SECTION_ID}`
    ) {
      scrollToMobileApp(true);
    }
  },
  { flush: 'post' },
);
watch(
  [section, courseId],
  ([next, course], [previous, fromCourse]) => {
    if (next) stopIntro?.();
    if (!next && typeof window !== 'undefined' && location.hash === `#${MOBILE_APP_SECTION_ID}`) {
      return;
    }
    // HomeBrowse restores focus to the previously opened book.
    if (next === previous && fromCourse && !course) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.air-topics') && active.offsetWidth)
      return;
    root.value
      ?.querySelector<HTMLElement>(next ? '.air-return' : '.air-logo')
      ?.focus({ preventScroll: true });
  },
  { flush: 'post' },
);
onMounted(() => {
  surface = mountKlein(canvas.value!, toggle.value!, reset.value!);
  surface?.setActive(atHome.value);
  if (atHome.value && !location.hash) intro();
  else if (atHome.value && location.hash === `#${MOBILE_APP_SECTION_ID}`) scrollToMobileApp(false);
});
onBeforeUnmount(() => {
  stopIntro?.();
  surface?.dispose();
});
</script>

<template>
  <div id="scs-air" :data-tone="tone">
    <HomeIcons />
    <div class="air-page" ref="root" :class="{ 'air-inside': section && !searchOpen }">
      <SiteHeader ref="header" :active="section?.id" v-model:search-open="searchOpen" />
      <main v-show="!searchOpen">
        <div class="air-home" v-show="atHome">
          <section class="air-hero air-wrap" aria-label="SCSWiki">
            <div class="air-pitch">
              <h1 lang="en" aria-label="Hello, CWNU!">Hello,<span>CWNU!</span></h1>
              <p>西华师范大学计算机学院学生知识库</p>
              <button
                class="air-launch"
                type="button"
                aria-controls="air-lookup"
                @click="header?.toggleSearch()"
              >
                <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
                <span>搜索课程、资料和校园服务</span><kbd aria-hidden="true">/</kbd>
              </button>
              <div class="air-hero-app" role="group" aria-label="SCSWiki 手机版下载">
                <a
                  class="air-app-pill air-app-pill--primary"
                  :href="MOBILE_APP_ARM64_APK_URL"
                  :download="MOBILE_APP_ARM64_FILENAME"
                >
                  <svg class="air-app-pill__icon" viewBox="0 0 24 24" aria-hidden="true">
                    <use href="#air-download" />
                  </svg>
                  <span>下载手机版 App ({{ MOBILE_APP_ARM64_SIZE_LABEL }})</span>
                </a>
                <button
                  type="button"
                  class="air-app-pill air-app-pill--secondary"
                  :aria-expanded="qrDialogOpen ? 'true' : 'false'"
                  :aria-controls="qrDialogId"
                  @click="qrDialogOpen = !qrDialogOpen"
                >
                  扫码安装
                </button>
              </div>
            </div>
            <figure class="air-art" aria-label="克莱因瓶">
              <div class="air-plinth">
                <canvas
                  ref="canvas"
                  tabindex="0"
                  class="air-klein"
                  role="img"
                  aria-label="流动的粒子克莱因瓶。拖动或按方向键旋转，空格键暂停，Home 键复位。"
                ></canvas>
              </div>
              <figcaption>
                <div class="air-colors" role="group" aria-label="克莱因瓶配色">
                  <SelectionMarker :selected="tone" ring />
                  <button
                    v-for="(name, key) in colors"
                    :key="key"
                    type="button"
                    :data-shade="key"
                    :aria-pressed="tone === key"
                    :aria-label="name"
                    @click="setTone(key)"
                  ></button>
                </div>
                <div class="air-transport">
                  <button
                    type="button"
                    ref="reset"
                    class="air-icon air-reset"
                    aria-label="恢复初始视角"
                  >
                    <svg class="line" aria-hidden="true"><use href="#air-restart" /></svg>
                  </button>
                  <button
                    type="button"
                    ref="toggle"
                    class="air-icon air-play"
                    data-playing="true"
                    aria-label="暂停光点"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="currentColor"
                      width="20"
                      height="20"
                      aria-hidden="true"
                    >
                      <g class="air-pause-shape">
                        <rect x="6" y="4.5" width="4.1" height="15" rx="1.6" />
                        <rect x="13.9" y="4.5" width="4.1" height="15" rx="1.6" />
                      </g>
                      <path
                        class="air-play-shape"
                        d="M6.5 5.7a1.5 1.5 0 0 1 2.24-1.32l11.05 6.3a1.51 1.51 0 0 1 0 2.64l-11.05 6.3A1.5 1.5 0 0 1 6.5 18.3z"
                      />
                    </svg>
                  </button>
                </div>
              </figcaption>
            </figure>
          </section>
          <nav class="air-dock" aria-label="常用入口">
            <div class="air-wrap air-shortcuts">
              <a v-for="item in shortcuts" :key="item.icon" :href="withBase(item.href)">
                <svg viewBox="0 0 32 32" aria-hidden="true">
                  <use :href="'#air-' + item.icon" />
                </svg>
                <span>{{ item.title }}</span>
              </a>
            </div>
          </nav>
          <HomeMobileApp v-if="!section" />
          <HomeContributors v-if="!section" />
        </div>
        <HomeBrowse v-if="section" :key="section.id" :section="section" :course-id="courseId" />
      </main>
      <SectionFooter v-if="section && !searchOpen" :section="section.id" />
      <footer class="air-footer" v-show="atHome">
        <div class="air-wrap">
          <span>由西华师大学生维护，非学校官方网站。</span>
          <div>
            <button type="button" @click="intro(true)">
              <svg class="line" aria-hidden="true"><use href="#air-restart" /></svg>重播开场
            </button>
            <a :href="withBase('/faq/content-correction')">内容纠错</a>
            <a :href="withBase(sectionHref('about'))">关于本站</a>
          </div>
        </div>
      </footer>
      <HomeAppQrDialog
        :dialog-id="qrDialogId"
        v-model:open="qrDialogOpen"
        @jump-to-section="scrollToMobileApp(true)"
      />
    </div>
  </div>
</template>
