<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { withBase } from 'vitepress';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import ReaderIcon from './ReaderIcon.vue';
import type { MaterialFile } from '../../materials';

// A keyed instance owns one file, including its worker, render task and text layer.
const props = defineProps<{
  file: MaterialFile;
  modal?: boolean;
  downloadName?: string;
  pages?: number;
}>();
const emit = defineEmits<{ close: [] }>();
const href = computed(() => withBase(props.file.href));
const isCrossOriginHref = computed(() => /^https?:\/\//i.test(props.file.href));

function handleDownloadClick(event: MouseEvent) {
  if (
    !isCrossOriginHref.value ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  void import('../api/download').then(({ downloadCrossOriginFile }) =>
    downloadCrossOriginFile(href.value, props.downloadName || props.file.title),
  );
}
const dialog = ref<HTMLDialogElement>();
const reader = ref<HTMLElement>();
const expandButton = ref<HTMLButtonElement>();
const viewer = ref<HTMLElement>();
const sheet = ref<HTMLElement>();
const pdf = shallowRef<PDFDocumentProxy>();
const page = ref(1);
const zoom = ref(100);
const width = ref(0);
const busy = ref(true);
const failed = ref(false);
const expanded = ref(false);
let resize: ResizeObserver;
let loading: PDFDocumentLoadingTask | undefined;
let renderer: typeof import('pdfjs-dist');
const request = new AbortController();
let inlineHeight = 0;
let returnToButton = false;
let renderedPage = 0;

async function expand() {
  // Moving the reader into the dialog must not shorten the page behind it.
  inlineHeight = reader.value?.offsetHeight ?? 0;
  returnToButton = expandButton.value === document.activeElement;
  expanded.value = true;
  await nextTick();
  dialog.value?.showModal();
}
function close() {
  expanded.value = false;
  if (props.modal) emit('close');
  else if (returnToButton) nextTick(() => expandButton.value?.focus({ preventScroll: true }));
}
defineExpose({ expand });
function go(value: number) {
  page.value = Math.min(pdf.value?.numPages ?? 1, Math.max(1, value));
}
function changePage(event: Event) {
  const field = event.target as HTMLInputElement;
  const value = Number(field.value);
  if (Number.isInteger(value) && value > 0) go(value);
  field.value = String(page.value);
}
function handleKey(event: KeyboardEvent) {
  // Keep the search list's keyboard navigation out of its preview dialog.
  if (expanded.value) event.stopPropagation();
  if (
    event.isComposing ||
    event.target instanceof HTMLInputElement ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  )
    return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    go(page.value + (event.key === 'ArrowLeft' ? -1 : 1));
  }
}

watch([page, zoom], () => {
  // Reaching either end disables the pressed button and would drop focus to the body.
  const control = document.activeElement;
  if (control instanceof HTMLButtonElement && reader.value?.contains(control))
    nextTick(() => {
      if (control.disabled) viewer.value?.focus({ preventScroll: true });
    });
});

async function fetchPdf() {
  // PDF.js 4 can reject inside its worker if destroyed while waiting for a network response.
  const response = await fetch(href.value, { signal: request.signal });
  if (!response.ok) throw new Error(`PDF 请求失败（HTTP ${response.status}）`);
  return response.arrayBuffer();
}

onMounted(async () => {
  if (props.modal) await expand();
  if (request.signal.aborted) return;
  resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width) width.value = Math.floor(entry.contentRect.width);
  });
  resize.observe(viewer.value!);
  try {
    const [module, data] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      fetchPdf(),
    ]);
    if (request.signal.aborted) return;
    renderer = module;
    renderer.GlobalWorkerOptions.workerSrc = worker;
    const root = new URL(
      import.meta.env.DEV ? __PDF_DEV_ROOT__ : withBase('/pdfjs/'),
      document.baseURI,
    );
    loading = renderer.getDocument({
      data,
      cMapUrl: root + 'cmaps/',
      standardFontDataUrl: root + 'standard_fonts/',
      isEvalSupported: false,
    });
    const doc = await loading.promise;
    if (!request.signal.aborted) pdf.value = doc;
  } catch (error) {
    if (!request.signal.aborted) {
      failed.value = true;
      busy.value = false;
      console.warn('无法读取课程资料', error);
    }
  }
});

watch(
  [pdf, page, width, zoom],
  async ([doc, number, size, percent], _, cleanup) => {
    if (!doc || !size) return;
    let cancelled = false;
    let drawing: RenderTask | undefined, layer: TextLayer | undefined;
    cleanup(() => {
      cancelled = true;
      drawing?.cancel();
      layer?.cancel();
    });
    busy.value = true;
    failed.value = false;
    try {
      const source = await doc.getPage(number);
      if (cancelled) return;
      const scale = (size * percent) / 100 / source.getViewport({ scale: 1 }).width;
      const viewport = source.getViewport({ scale });
      // Limit pixel allocation on high-DPI phones and on very tall scans.
      const ratio = Math.min(
        2.5,
        Math.max(1.5, devicePixelRatio),
        Math.sqrt(8_000_000 / (viewport.width * viewport.height)),
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width * ratio);
      canvas.height = Math.round(viewport.height * ratio);
      canvas.setAttribute('aria-hidden', 'true');
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D unavailable');
      drawing = source.render({
        canvasContext: context,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
      });
      await drawing.promise;
      if (cancelled) return;
      const text = document.createElement('div');
      text.className = 'reader-text';
      const paper = sheet.value!;
      const scroll = viewer.value!;
      const factor =
        renderedPage === number && paper.clientWidth ? viewport.width / paper.clientWidth : 0;
      const left = scroll.scrollLeft * factor;
      const top = scroll.scrollTop * factor;
      paper.style.width = viewport.width + 'px';
      paper.style.setProperty('--scale-factor', String(scale));
      paper.replaceChildren(canvas, text);
      scroll.scrollTo(left, top);
      renderedPage = number;
      busy.value = false;
      layer = new renderer.TextLayer({
        textContentSource: source.streamTextContent(),
        container: text,
        viewport,
      });
      await layer.render().catch((error) => {
        if (!cancelled) console.warn('文字层加载失败', error);
      });
    } catch (error) {
      if (!cancelled) {
        failed.value = true;
        busy.value = false;
        console.warn('无法预览此页', error);
      }
    }
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  request.abort();
  resize?.disconnect();
  void loading?.destroy();
});
</script>
<template>
  <dialog
    ref="dialog"
    class="reader-dialog"
    aria-label="资料预览"
    @close="close"
    @click.self="dialog?.close()"
  ></dialog>
  <div v-if="expanded && !modal" :style="{ height: inlineHeight + 'px' }" aria-hidden="true"></div>
  <Teleport :to="dialog ?? 'body'" :disabled="!expanded">
    <section ref="reader" class="reader" aria-label="PDF 预览" @keydown="handleKey">
      <header class="reader-head">
        <strong :title="file.title">{{
          pages && !expanded ? 'PDF · ' + pages + ' 页' : file.title
        }}</strong>
        <a
          v-if="!failed"
          :href="href"
          target="_blank"
          rel="noopener"
          :aria-label="'打开原文件 ' + file.title"
          ><ReaderIcon name="external" /><span>原文件</span></a
        >
        <a
          :href="href"
          :download="downloadName ?? ''"
          :aria-label="'下载' + file.title"
          @click="handleDownloadClick"
          ><ReaderIcon name="download" /><span>下载</span></a
        >
        <button
          v-if="!expanded"
          ref="expandButton"
          type="button"
          aria-label="放大预览"
          @click="expand"
        >
          <ReaderIcon name="expand" />
        </button>
        <button v-else type="button" aria-label="关闭预览" autofocus @click="dialog?.close()">
          <ReaderIcon name="close" />
        </button>
      </header>
      <div class="reader-tools" role="group" aria-label="翻页和缩放">
        <button aria-label="上一页" type="button" :disabled="page <= 1" @click="go(page - 1)">
          <ReaderIcon name="prev" />
        </button>
        <label
          ><input
            :value="page"
            aria-label="页码"
            inputmode="numeric"
            :disabled="!pdf"
            @focus="($event.target as HTMLInputElement).select()"
            @keydown.enter.prevent="viewer?.focus({ preventScroll: true })"
            @change="changePage"
          /><span aria-live="polite">/ {{ pdf?.numPages ?? '–' }}</span></label
        >
        <button
          aria-label="下一页"
          type="button"
          :disabled="!pdf || page >= pdf.numPages"
          @click="go(page + 1)"
        >
          <ReaderIcon name="next" />
        </button>
        <i aria-hidden="true"></i>
        <button aria-label="缩小" type="button" :disabled="!pdf || zoom <= 75" @click="zoom -= 25">
          <ReaderIcon name="minus" />
        </button>
        <button
          :aria-label="`${zoom}%，适应宽度`"
          class="reader-scale"
          type="button"
          :disabled="!pdf"
          @click="zoom = 100"
        >
          {{ zoom }}%
        </button>
        <button aria-label="放大" type="button" :disabled="!pdf || zoom >= 300" @click="zoom += 25">
          <ReaderIcon name="plus" />
        </button>
      </div>
      <div
        ref="viewer"
        class="reader-scroll"
        :aria-busy="busy"
        tabindex="0"
        role="region"
        :aria-label="file.title + '，第 ' + page + ' 页'"
      >
        <div v-show="!failed" ref="sheet" class="reader-paper"></div>
        <span v-if="busy" class="reader-loading" role="status">正在载入…</span>
        <p v-if="failed" class="reader-error" role="alert">
          这页暂时无法预览。<a :href="href" target="_blank" rel="noopener"
            >打开原文件 <ReaderIcon name="open"
          /></a>
        </p>
      </div>
    </section>
  </Teleport>
</template>
<style scoped>
.reader-dialog {
  position: fixed;
  inset: 0;
  border: 0;
  background: none;
  padding: 0;
  margin: auto;
  max-width: none;
  max-height: none;
  width: min(1230px, 96vw);
  overflow: visible;
  color: var(--inside-ink);
}
.reader-dialog::backdrop {
  background: #11172caa;
  backdrop-filter: blur(8px);
}
:global(html:has(.reader-dialog[open])) {
  overflow: hidden;
}
.reader {
  container-type: inline-size;
  position: relative;
  color: var(--inside-ink);
  background: color-mix(in srgb, var(--inside-line) 62%, var(--inside-bg));
  border-radius: 20px;
  border: 1px solid var(--inside-line);
  overflow: hidden;
  line-height: 1.4;
  box-shadow: 0 9px 28px -17px #19224c2e;
  --control: 36px;
}
.reader-head,
.reader-tools,
.reader :is(a, button),
.reader label {
  display: flex;
  align-items: center;
}
.reader-head,
.reader-tools {
  gap: 4px;
}
.reader :is(a, button) {
  cursor: pointer;
  justify-content: center;
  gap: 6px;
  height: var(--control);
  min-width: var(--control);
  padding: 0;
  background: transparent;
  color: inherit;
  border-radius: 10px;
  font: inherit;
  letter-spacing: normal;
  text-decoration: none;
  transition: background 0.18s;
}
.reader :is(a, button):not(:disabled):hover {
  background: color-mix(in srgb, var(--inside-accent) 9%, transparent);
}
.reader button:disabled {
  cursor: default;
  color: var(--inside-muted);
  opacity: 0.52;
}
.reader-head {
  padding: 9px 12px 9px 20px;
  background: var(--inside-paper);
  border-bottom: 1px solid var(--inside-line);
  font-size: 15px;
}
.reader-head strong {
  min-width: 0;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
  font-weight: 600;
  color: inherit;
  margin-right: auto;
}
.reader-head a {
  padding: 0 10px;
  flex: none;
  color: var(--inside-accent);
  font-size: 14px;
}
.reader-tools {
  justify-content: center;
  font-size: 14px;
  padding: 4px 0;
  background: var(--inside-bg);
  color: var(--inside-deep);
  border-bottom: 1px solid var(--inside-line);
  font-variant-numeric: tabular-nums;
}
.reader-tools label {
  gap: 7px;
}
.reader-tools input {
  text-align: center;
  color: var(--inside-ink);
  background: var(--inside-paper);
  border: 1px solid var(--inside-line);
  width: 38px;
  height: 28px;
  font: inherit;
  border-radius: 6px;
}
.reader-tools i {
  height: 16px;
  width: 1px;
  background: var(--inside-line);
  margin: 0 12px;
}
.reader-tools .reader-scale {
  min-width: 51px;
}
.reader-scroll {
  position: relative;
  overflow: auto;
  padding: 16px;
  max-height: clamp(300px, min(70svh, 100svh - 244px), 900px);
  min-height: 220px;
  scrollbar-gutter: stable both-edges;
}
.reader-scroll:focus-visible {
  outline-offset: -2px;
}
.reader-paper {
  box-shadow: 0 2px 8px #181e3b24;
  position: relative;
  margin: auto;
  background: white;
  color-scheme: light;
}
.reader-paper :deep(canvas) {
  width: 100%;
  display: block;
}
.reader-paper :deep(.reader-text) {
  position: absolute;
  inset: 0;
  overflow: clip;
  text-align: initial;
  line-height: 1;
  text-size-adjust: none;
  transform-origin: 0 0;
  forced-color-adjust: none;
}
.reader-paper :deep(.reader-text :is(span, br)) {
  color: transparent;
  position: absolute;
  white-space: pre;
  cursor: text;
  transform-origin: 0 0;
}
.reader-paper :deep(.reader-text ::selection) {
  background: #488bfc4a;
}
.reader-loading,
.reader-error {
  position: absolute;
  inset: 50% auto auto 50%;
  transform: translate(-50%, -50%);
  width: max-content;
  max-width: calc(100% - 24px);
  text-align: center;
  color: var(--inside-muted);
  background: var(--inside-paper);
  box-shadow: 0 1px 7px #12131b10;
  border-radius: 10px;
  padding: 11px 18px;
  font-size: 14px;
}
.reader-error a {
  display: inline-flex;
  vertical-align: middle;
  white-space: nowrap;
  color: var(--inside-accent);
}
.reader-dialog .reader {
  display: grid;
  grid-template-rows: auto auto minmax(0, 1fr);
  height: 94dvh;
}
.reader-dialog .reader-scroll {
  display: flex;
  flex-direction: column;
  max-height: none;
  min-height: 0;
  overscroll-behavior: contain;
}
.reader-dialog .reader-paper {
  flex: none;
}
@container (max-width:520px) {
  .reader-head {
    padding: 6px 7px 6px 15px;
    font-size: 14px;
  }
  .reader-head a {
    padding: 0;
  }
  .reader-head a span {
    display: none;
  }
  .reader-scroll {
    padding: 6px 8px 10px;
    min-height: 175px;
    max-height: 58svh;
    scrollbar-gutter: auto;
  }
  .reader-tools {
    padding-block: 2px;
    gap: 0;
    font-size: 13px;
  }
  .reader-tools i {
    margin: 0 3px;
  }
  .reader-tools input {
    width: 32px;
  }
}
@container (max-width:300px) {
  .reader-tools button {
    min-width: 30px;
  }
  .reader-tools .reader-scale {
    min-width: 43px;
  }
  .reader-tools label {
    gap: 4px;
  }
}
@media (max-width: 680px) {
  .reader-dialog {
    width: 100vw;
  }
  .reader-dialog .reader {
    height: 100dvh;
    border: none;
    border-radius: 0;
    --control: 42px;
    padding-top: env(safe-area-inset-top);
  }
  .reader-dialog .reader-scroll {
    padding-bottom: max(12px, env(safe-area-inset-bottom));
  }
}
@media (prefers-reduced-transparency: reduce) {
  .reader-dialog::backdrop {
    backdrop-filter: none;
    background: #11172ce8;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .reader-dialog[open] {
    animation: reader-open 0.19s ease-out;
  }
  @keyframes reader-open {
    from {
      opacity: 0.3;
      transform: translateY(8px) scale(0.99);
    }
  }
}
</style>
