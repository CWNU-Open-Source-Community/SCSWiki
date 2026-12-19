<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { getScrollOffset, onContentUpdated, useData, withBase } from 'vitepress';
import { readerHeadings, readerTopics } from '../reader-nav';
import ReaderIcon from './ReaderIcon.vue';
import '../reader-nav.css';

const props = defineProps<{ wide?: boolean; sectionTitle?: string }>();
const { theme, page, frontmatter, hash } = useData();
const topics = computed(() => readerTopics(theme.value.sidebar, page.value.relativePath));
const topicLabel = computed(() => {
  const title = topics.value[0]?.title;
  return title === props.sectionTitle ? '同栏文章' : title;
});
const headings = shallowRef<ReturnType<typeof readerHeadings>>([]);
const compact = ref(false);
const expanded = ref<'topics' | 'outline'>();
const showOutline = computed(() =>
  compact.value ? expanded.value === 'outline' : expanded.value !== 'topics',
);
const nav = ref<HTMLElement>();
const topicButton = ref<HTMLButtonElement>();
const outlineButton = ref<HTMLButtonElement>();
const topicList = ref<HTMLElement>();
const outline = ref<HTMLElement>();
const active = ref('');
const marker = ref(0);
let frame = 0;
let resize: ResizeObserver;
let media: MediaQueryList;

function toggle(panel: 'topics' | 'outline') {
  expanded.value = expanded.value === panel ? undefined : panel;
}

function dismiss() {
  if (!expanded.value) return;
  (expanded.value === 'topics' ? topicButton : outlineButton).value?.focus();
  expanded.value = undefined;
}

function outside(event: Event) {
  if (!nav.value?.contains(event.target as Node)) expanded.value = undefined;
}

function setLayout() {
  compact.value = props.wide || !media.matches;
  expanded.value = undefined;
}

function reveal(heading: HTMLElement) {
  const details = heading.closest('details');
  if (details) details.open = true;
}

function follow(event: MouseEvent, heading: HTMLElement) {
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  // VitePress measures the anchor in capture phase, before these disclosures change height.
  const moves = compact.value || heading.closest('details:not([open])');
  reveal(heading);
  expanded.value = undefined;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  if (moves) requestAnimationFrame(() => heading.scrollIntoView());
}

function syncHash() {
  const match = headings.value.find(({ id }) => '#' + encodeURIComponent(id) === hash.value);
  if (match) reveal(match.heading);
  schedule();
}

function track() {
  frame = 0;
  const offset = getScrollOffset();
  const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
  let current = '';
  for (const { heading, id } of headings.value) {
    if (!heading.getClientRects().length) continue;
    const top = heading.getBoundingClientRect().top;
    // Near the end several headings can share the same scroll position.
    if (bottom && top >= offset - 1 && '#' + encodeURIComponent(id) === hash.value) {
      current = id;
      break;
    }
    if (current && top > offset + 16 && (!bottom || !window.scrollY)) break;
    current = id;
  }
  active.value = current;
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(track);
}

function alignCurrent(list?: HTMLElement) {
  const selected = list?.querySelector<HTMLElement>('[aria-current]');
  if (!list || !selected || !list.clientHeight) return;
  if (list === outline.value) marker.value = selected.offsetTop + selected.offsetHeight / 2;
  if (
    selected.offsetTop < list.scrollTop ||
    selected.offsetTop + selected.offsetHeight > list.scrollTop + list.clientHeight
  ) {
    list.scrollTop = selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
  }
}

watch(hash, syncHash, { flush: 'post' });
watch([active, expanded, compact], async () => {
  // v-show restores the panel's dimensions in the same update as its trigger.
  await nextTick();
  if (showOutline.value) alignCurrent(outline.value);
  if (expanded.value === 'topics') alignCurrent(topicList.value);
});
onMounted(() => {
  media = matchMedia('(min-width: 961px)');
  setLayout();
  media.addEventListener('change', setLayout);
  const article = document.getElementById('reader-article');
  if (article && frontmatter.value.outline !== false) {
    // A history traversal can replace the Markdown nodes without changing the route.
    onContentUpdated(() => {
      headings.value = readerHeadings(article);
      syncHash();
    });
    resize = new ResizeObserver(() => {
      schedule();
      alignCurrent(outline.value);
    });
    resize.observe(article);
  }
  window.addEventListener('scroll', schedule, { passive: true });
  // Closing an inline panel on pointerdown moves the next link out from under the pointer.
  document.addEventListener('click', outside);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  resize?.disconnect();
  media.removeEventListener('change', setLayout);
  window.removeEventListener('scroll', schedule);
  document.removeEventListener('click', outside);
});
</script>

<template>
  <nav
    v-if="topics.length || headings.length"
    ref="nav"
    class="reader-nav"
    :class="{ 'is-wide': wide }"
    aria-label="阅读导航"
    @keydown.esc="dismiss"
  >
    <template v-if="topics.length">
      <button
        ref="topicButton"
        type="button"
        class="reader-nav-topic"
        aria-controls="reader-topics"
        :aria-expanded="expanded === 'topics'"
        @click="toggle('topics')"
      >
        {{ topicLabel }}<ReaderIcon name="next" />
      </button>
      <div
        v-show="expanded === 'topics'"
        ref="topicList"
        id="reader-topics"
        class="reader-nav-list"
      >
        <div v-for="(group, index) in topics" :key="group.title">
          <strong v-if="index">{{ group.title }}</strong>
          <a
            v-for="link in group.links"
            :key="link.link"
            :href="withBase(link.link)"
            :aria-current="link.current ? 'page' : undefined"
            @click="expanded = undefined"
            >{{ link.text }}</a
          >
        </div>
      </div>
    </template>
    <template v-if="headings.length">
      <button
        v-if="compact"
        ref="outlineButton"
        type="button"
        aria-controls="reader-outline"
        :aria-expanded="showOutline"
        @click="toggle('outline')"
      >
        本页目录<ReaderIcon name="next" />
      </button>
      <strong v-else-if="showOutline" class="reader-nav-label">本页目录</strong>
      <div v-show="showOutline" ref="outline" id="reader-outline" class="reader-nav-list">
        <i
          v-if="active"
          aria-hidden="true"
          :style="{ transform: 'translateY(' + marker + 'px)' }"
        />
        <a
          v-for="item in headings"
          :key="item.id"
          :href="'#' + encodeURIComponent(item.id)"
          :class="{ nested: item.nested }"
          :aria-current="item.id === active ? 'location' : undefined"
          @click="follow($event, item.heading)"
          >{{ item.text }}</a
        >
      </div>
    </template>
  </nav>
</template>
