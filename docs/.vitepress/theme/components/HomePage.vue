<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { siteSections, shortcuts } from '../../site-map';
import { allSections } from '../home/catalog';
import { mountKlein, type Tone } from '../home/klein';
import { playIntro } from '../home/channel';
import HomeIcons from '../home/HomeIcons.vue';
import HomeBrowse from '../home/HomeBrowse.vue';
import HomeSearch from '../home/HomeSearch.vue';
import SelectionMarker from '../home/SelectionMarker.vue';
import '../home/home.css';

const page = ref<HTMLElement>();
const assistantTarget = inject('scsAssistantTarget', ref<HTMLElement | null>(null));
const canvas = ref<HTMLCanvasElement>();
const toggle = ref<HTMLButtonElement>();
const reset = ref<HTMLButtonElement>();
const menuButton = ref<HTMLButtonElement>();
const colors = { silver: '银灰', graphite: '石墨', lilac: '雾紫' };
const tone = ref<Tone>('silver');
const hash = ref('');
const menuOpen = ref(false);
const searchOpen = ref(false);
const section = computed(() => allSections.find((item) => item.id === hash.value.split('/')[0]));
const courseId = computed(() => hash.value.split('/')[1]);
const atHome = computed(() => !section.value && !searchOpen.value);
let surface: ReturnType<typeof mountKlein>;
let stopIntro: ReturnType<typeof playIntro>;
let origin: HTMLElement | null = null;

function setTone(key: Tone) {
  if (tone.value === key) return;
  tone.value = key;
  surface?.setTone(key);
}
function intro(replay = false) {
  stopIntro?.();
  stopIntro = playIntro(page.value!, replay);
}

function syncHash() {
  hash.value = location.hash.slice(1);
  menuOpen.value = searchOpen.value = false;
  window.scrollTo(0, 0);
}
function handleLink(event: MouseEvent) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const link = (event.target as Element).closest('a');
  if (!link || link.pathname !== location.pathname || link.origin !== location.origin) return;
  // Selecting the current hash again does not emit hashchange.
  if (menuOpen.value || searchOpen.value) syncHash();
  if (!link.closest('.air-topics') || !link.offsetWidth)
    nextTick(() => {
      page.value
        ?.querySelector<HTMLElement>(section.value ? '.air-return' : '.air-logo')
        ?.focus({ preventScroll: true });
    });
}
function closeOnLeave(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null))
    menuOpen.value = false;
}
function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value)
    nextTick(() => page.value?.querySelector<HTMLElement>('.air-topics a')?.focus());
}
function closeSearch() {
  searchOpen.value = false;
  nextTick(() => origin?.focus({ preventScroll: true }));
}
function toggleSearch() {
  if (searchOpen.value) {
    closeSearch();
    return;
  }
  origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  menuOpen.value = false;
  searchOpen.value = true;
  window.scrollTo(0, 0);
}
function handleKey(event: KeyboardEvent) {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    document.querySelector('.scs-intro[open]')
  )
    return;
  if (event.key === 'Escape') {
    if (menuOpen.value) {
      menuOpen.value = false;
      menuButton.value?.focus();
    } else if (searchOpen.value) {
      event.preventDefault();
      closeSearch();
    }
    return;
  }
  if (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable]'))
    return;
  if (
    (event.key === '/' && !event.metaKey && !event.ctrlKey) ||
    (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))
  ) {
    event.preventDefault();
    toggleSearch();
  }
}

watch(atHome, (value) => surface?.setActive(value), { flush: 'post' });
onMounted(() => {
  if (location.hash) syncHash();
  surface = mountKlein(canvas.value!, toggle.value!, reset.value!);
  surface?.setActive(atHome.value);
  if (!location.hash) intro();
  window.addEventListener('hashchange', syncHash);
  window.addEventListener('keydown', handleKey);
});
onBeforeUnmount(() => {
  stopIntro?.();
  surface?.dispose();
  window.removeEventListener('hashchange', syncHash);
  window.removeEventListener('keydown', handleKey);
});
</script>

<template>
  <div id="scs-air" :data-tone="tone" @click="handleLink">
    <HomeIcons />
    <div class="air-page" ref="page">
      <header class="air-bar" :data-open="menuOpen || undefined" @focusout="closeOnLeave">
        <div class="air-wrap air-line">
          <a :href="withBase('/')" class="air-logo" aria-label="SCSWiki 首页">
            <svg width="36" height="34" viewBox="0 0 44 40" aria-hidden="true" fill="none">
              <defs>
                <linearGradient
                  id="air-band"
                  x1="2"
                  y1="32"
                  x2="41"
                  y2="7"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop stop-color="#141416" />
                  <stop offset=".38" stop-color="#434449" />
                  <stop offset=".57" stop-color="#151519" />
                  <stop offset="1" stop-color="#18181b" />
                </linearGradient>
              </defs>
              <path
                stroke="url(#air-band)"
                stroke-width="6.35"
                d="M22 19.95C22.2 11 24.4 5 30.97 5a9.03 9.03 0 0 1 0 18.06C24.1 23.06 19.9 16.9 13 16.9A9.05 9.05 0 1 0 22 26"
                transform="rotate(11 22 20)"
              />
              <path
                stroke="#171719"
                stroke-width="6.35"
                d="M21.96 25.98c.02-1.08.02-2.23.02-3.28"
                transform="rotate(11 22 20)"
              />
            </svg>
            <span>SCSWiki</span>
          </a>
          <nav class="air-topics" id="air-topics" aria-label="知识库栏目">
            <SelectionMarker :selected="section?.id" />
            <a
              v-for="item in siteSections"
              :key="item.id"
              :href="'#' + item.id"
              :aria-current="section === item ? 'page' : undefined"
              >{{ item.title }}</a
            >
          </nav>
          <div class="air-actions">
            <span class="air-assistant" ref="assistantTarget"></span>
            <button
              class="air-icon air-find"
              type="button"
              aria-label="搜索"
              aria-controls="air-lookup"
              :aria-expanded="searchOpen"
              @click="toggleSearch"
            >
              <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
            </button>
            <a
              class="air-icon air-github"
              aria-label="在 GitHub 上查看 SCSWiki"
              href="https://github.com/CWNU-Open-Source-Community/SCSWiki"
              target="_blank"
              rel="noopener noreferrer"
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  d="M12 .7a11.6 11.6 0 0 0-3.66 22.6c.58.1.79-.26.79-.56v-2.17c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.78 1.2 1.78 1.2 1.03 1.77 2.71 1.26 3.37.97.11-.75.4-1.26.73-1.55-2.58-.29-5.29-1.29-5.29-5.74 0-1.27.45-2.31 1.2-3.12-.12-.3-.52-1.48.12-3.08 0 0 .97-.31 3.19 1.19a11.15 11.15 0 0 1 5.8 0c2.22-1.5 3.19-1.19 3.19-1.19.64 1.6.24 2.78.12 3.08.75.81 1.2 1.85 1.2 3.12 0 4.46-2.72 5.44-5.3 5.73.42.36.79 1.06.79 2.14v3.19c0 .31.21.67.8.56A11.6 11.6 0 0 0 12 .7Z"
                />
              </svg>
            </a>
            <button
              class="air-icon air-menu"
              type="button"
              ref="menuButton"
              :aria-label="menuOpen ? '关闭栏目' : '打开栏目'"
              :aria-expanded="menuOpen"
              @click="toggleMenu"
              aria-controls="air-topics"
            >
              <svg class="line" aria-hidden="true" viewBox="0 0 24 24">
                <path d="M3 9H21" />
                <path d="M3 15H21" />
              </svg>
            </button>
          </div>
        </div>
      </header>
      <main>
        <div class="air-home" v-show="atHome">
          <section class="air-hero air-wrap" aria-label="SCSWiki">
            <div class="air-pitch">
              <h1 lang="en" aria-label="Hello, CWNU!">Hello,<span>CWNU!</span></h1>
              <p>西华师范大学计算机学院学生知识库</p>
              <button
                class="air-launch"
                type="button"
                aria-controls="air-lookup"
                aria-label="搜索知识库"
                @click="toggleSearch"
              >
                <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
                <span>搜索课程、资料和校园服务</span><kbd aria-hidden="true">/</kbd>
              </button>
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
        </div>
        <HomeSearch v-if="searchOpen" @close="closeSearch" />
        <HomeBrowse v-else-if="section" :key="hash" :section="section" :course-id="courseId" />
      </main>
      <footer class="air-footer" v-show="atHome">
        <div class="air-wrap">
          <span>由西华师大学生维护，非学校官方网站。</span>
          <div>
            <button type="button" @click="intro(true)">
              <svg class="line" aria-hidden="true"><use href="#air-restart" /></svg>重播开场
            </button>
            <a :href="withBase('/faq/content-correction')">内容纠错</a>
            <a href="#about">关于本站</a>
          </div>
        </div>
      </footer>
    </div>
  </div>
</template>
