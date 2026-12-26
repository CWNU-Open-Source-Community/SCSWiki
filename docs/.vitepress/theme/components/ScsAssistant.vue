<script setup lang="ts">
import { inBrowser, useRouter, withBase } from 'vitepress';
import { nextTick, onBeforeUnmount, ref } from 'vue';
import MarkdownIt from 'markdown-it';

defineProps<{ target: HTMLElement | null }>();

type AssistantSource = {
  title: string;
  url: string;
  content_type: string;
  status: string;
  score: number;
  headingPath: string[];
  warnings: string[];
};

type AssistantResponse = {
  answer: string;
  sources: AssistantSource[];
  warnings: string[];
};

type UiMessage = {
  id: string;
  role: 'assistant' | 'user';
  content: string;
  sources?: AssistantSource[];
  warnings?: string[];
};

const autoScrollBottomThresholdPx = 64;
const imeCompositionEndGuardMs = 50;

const apiBase = (import.meta.env.VITE_SCS_ASSISTANT_API_BASE ?? '').replace(/\/+$/g, '');
const isEnabled = apiBase.length > 0;
const router = useRouter();
const externalHttpRe = /^https?:\/\//i;
const unsafeSchemeRe = /^(javascript|data|vbscript|file):/i;

function stripControlAndSpace(value: string): string {
  let result = '';

  for (const ch of value) {
    if (ch.charCodeAt(0) > 0x20) {
      result += ch;
    }
  }

  return result;
}

function isInternalSiteHref(href: string): boolean {
  return href.startsWith('/') && !href.startsWith('//');
}

function isExternalHttpHref(href: string): boolean {
  return externalHttpRe.test(href);
}

function isSafeHref(href: string): boolean {
  const trimmed = href.trim();

  if (!trimmed) {
    return false;
  }

  if (unsafeSchemeRe.test(stripControlAndSpace(trimmed))) {
    return false;
  }

  return isInternalSiteHref(trimmed) || isExternalHttpHref(trimmed) || trimmed.startsWith('#');
}

function formatInternalHref(href: string): string {
  const hashIndex = href.indexOf('#');

  if (hashIndex === -1) {
    return withBase(href);
  }

  const pathPart = href.slice(0, hashIndex) || '/';
  const hashPart = href.slice(hashIndex);
  return `${withBase(pathPart)}${hashPart}`;
}

function formatSourceHref(url: string): string {
  const trimmed = url.trim();

  if (isInternalSiteHref(trimmed)) {
    return formatInternalHref(trimmed);
  }

  if (isExternalHttpHref(trimmed)) {
    return trimmed;
  }

  return '#';
}

function formatSourceTitle(source: AssistantSource): string {
  const title = source.title.trim();
  const leaf = (source.headingPath ?? [])
    .map((heading) => heading.trim())
    .filter(Boolean)
    .at(-1);

  if (!title) {
    return leaf ?? source.url;
  }

  if (leaf && leaf !== title) {
    return `${title} · ${leaf}`;
  }

  return title;
}

function isHtmlRoutePath(pathname: string): boolean {
  const lastSegment = pathname.split('/').pop() ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');

  if (dotIndex === -1) {
    return true;
  }

  const ext = lastSegment.slice(dotIndex + 1).toLowerCase();
  return ext === 'html' || ext === 'htm';
}

const markdown = new MarkdownIt({
  breaks: true,
  html: false,
  linkify: false,
});

markdown.disable('image');
markdown.validateLink = (url: string) => isSafeHref(url);

const renderToken: NonNullable<typeof markdown.renderer.rules.link_open> = (
  tokens,
  idx,
  options,
  _env,
  self,
) => self.renderToken(tokens, idx, options);
const defaultLinkOpen = markdown.renderer.rules.link_open ?? renderToken;

markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const rawHref = (token.attrGet('href') ?? '').trim();

  if (isInternalSiteHref(rawHref)) {
    token.attrSet('href', formatInternalHref(rawHref));
    token.attrJoin('class', 'scs-assistant__link is-internal');
  } else if (isExternalHttpHref(rawHref)) {
    token.attrSet('href', rawHref);
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
    token.attrJoin('class', 'scs-assistant__link is-external');
  } else if (rawHref.startsWith('#')) {
    token.attrSet('href', rawHref);
    token.attrJoin('class', 'scs-assistant__link is-internal');
  } else {
    token.attrSet('href', '#');
    token.attrJoin('class', 'scs-assistant__link');
  }

  return defaultLinkOpen(tokens, idx, options, env, self);
};

const isOpen = ref(false);
const opener = ref<HTMLButtonElement>();
const question = ref<HTMLTextAreaElement>();
const isLoading = ref(false);
const input = ref('');
const messagesEl = ref<HTMLDivElement | null>(null);
const messages = ref<UiMessage[]>([
  {
    content: '你好，可以直接提问。',
    id: 'hello',
    role: 'assistant',
  },
]);

let activeAbortController: AbortController | null = null;
let stoppedByUser = false;
let lastCompositionEndAt: number | null = null;

const contentTypeLabels: Record<string, string> = {
  archived: '历史归档',
  experience: '学生经验',
  'official-source': '公开正式来源整理',
  verified: '维护者核验',
};

const statusLabels: Record<string, string> = {
  active: '有效',
  archived: '已归档',
  draft: '草稿',
  'needs-review': '待核验',
};

onBeforeUnmount(() => {
  activeAbortController?.abort();
  activeAbortController = null;
});

function closeAssistant() {
  isOpen.value = false;
  opener.value?.focus({ preventScroll: true });
}

async function toggleAssistant() {
  if (isOpen.value) return closeAssistant();
  isOpen.value = true;
  await nextTick();
  question.value?.focus({ preventScroll: true });
  void scrollToBottom({ force: true });
}

function handleCompositionEnd(event: CompositionEvent) {
  lastCompositionEndAt = event.timeStamp;
}

function handleInputEnter(event: KeyboardEvent) {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    (lastCompositionEndAt !== null &&
      Math.abs(event.timeStamp - lastCompositionEndAt) < imeCompositionEndGuardMs)
  ) {
    return;
  }

  event.preventDefault();
  void sendMessage();
}

function stopGenerating() {
  if (!activeAbortController) {
    return;
  }

  stoppedByUser = true;
  activeAbortController.abort();
}

async function sendMessage() {
  const message = input.value.trim();

  if (!message || isLoading.value || !isEnabled) {
    return;
  }

  const history = messages.value
    .filter((item) => item.id !== 'hello')
    .slice(-4)
    .map((item) => ({
      content: item.content,
      role: item.role,
    }));

  messages.value.push({
    content: message,
    id: window.crypto.randomUUID(),
    role: 'user',
  });
  input.value = '';
  isLoading.value = true;
  stoppedByUser = false;

  const controller = new AbortController();
  activeAbortController = controller;

  const assistantMessageId = window.crypto.randomUUID();
  messages.value.push({
    content: '',
    id: assistantMessageId,
    role: 'assistant',
  });
  await scrollToBottom({ force: true });

  try {
    const response = await fetch(`${apiBase}/api/assistant/chat`, {
      body: JSON.stringify({
        history,
        message,
        stream: true,
      }),
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
      },
      method: 'POST',
      signal: controller.signal,
    });

    if (!response.ok) {
      let errorDetail = '';
      try {
        const body = (await response.json()) as { error?: { message?: string } };
        errorDetail = body.error?.message ?? '';
      } catch {
        errorDetail = '';
      }
      throw new Error(errorDetail || `请求失败（状态码 ${response.status}）`);
    }

    if (response.headers.get('content-type')?.includes('text/event-stream') && response.body) {
      await readAssistantStream(response, assistantMessageId);
    } else {
      const shouldFollow = isNearBottom();
      const result = (await response.json()) as AssistantResponse;
      updateMessage(assistantMessageId, (item) => {
        item.content = result.answer;
        item.sources = result.sources;
        item.warnings = result.warnings;
      });
      if (shouldFollow) {
        await scrollToBottom({ force: true });
      }
    }

    const finalMessage = messages.value.find((item) => item.id === assistantMessageId);

    if (!finalMessage?.content.trim()) {
      updateMessage(assistantMessageId, (item) => {
        item.content = '模型暂时没有返回最终答案，请稍后再试。';
      });
    }
  } catch (error) {
    const shouldFollow = isNearBottom();
    const isAbortError =
      stoppedByUser || (error instanceof DOMException && error.name === 'AbortError');

    if (isAbortError) {
      updateMessage(assistantMessageId, (item) => {
        if (item.content.trim()) {
          item.content = `${item.content.trimEnd()}\n\n（已停止生成）`;
        } else {
          item.content = '已停止生成。';
        }
      });
    } else {
      const detail = error instanceof Error && error.message ? error.message : '请稍后再试。';
      updateMessage(assistantMessageId, (item) => {
        if (item.content.trim()) {
          item.content = `${item.content.trimEnd()}\n\n> 回答未完整生成：${detail}`;
        } else {
          item.content = `暂时无法连接智能助手：${detail}`;
        }
      });
    }

    if (shouldFollow) {
      await scrollToBottom({ force: true, instant: true });
    }
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    stoppedByUser = false;
    isLoading.value = false;
  }
}

async function readAssistantStream(response: Response, targetId: string) {
  const reader = response.body?.getReader();

  if (!reader) {
    throw new Error('流式响应为空。');
  }

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, '\n');
    let frameEnd = buffer.indexOf('\n\n');

    while (frameEnd !== -1) {
      const frame = buffer.slice(0, frameEnd);
      buffer = buffer.slice(frameEnd + 2);
      const shouldFollow = isNearBottom();
      handleAssistantStreamFrame(frame, targetId);
      if (shouldFollow) {
        await scrollToBottom({ force: true, instant: true });
      }
      frameEnd = buffer.indexOf('\n\n');
    }
  }
}

function handleAssistantStreamFrame(frame: string, targetId: string) {
  const event =
    frame
      .split(/\r?\n/)
      .find((line) => line.startsWith('event:'))
      ?.slice(6)
      .trim() ?? 'message';
  const data = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');

  if (!data) {
    return;
  }

  const payload = JSON.parse(data) as {
    delta?: string;
    message?: string;
    sources?: AssistantSource[];
    warnings?: string[];
  };

  if (event === 'delta') {
    appendMessageContent(targetId, payload.delta ?? '');
    return;
  }

  if (event === 'done') {
    updateMessage(targetId, (item) => {
      item.sources = payload.sources ?? [];
      item.warnings = payload.warnings ?? [];
    });
    return;
  }

  if (event === 'error') {
    throw new Error(payload.message || '智能助手请求失败，请稍后再试。');
  }
}

function appendMessageContent(id: string, delta: string) {
  if (!delta) {
    return;
  }

  updateMessage(id, (item) => {
    item.content += delta;
  });
}

function updateMessage(id: string, updater: (message: UiMessage) => void) {
  const message = messages.value.find((item) => item.id === id);

  if (message) {
    updater(message);
  }
}

function handleMessagesClick(event: MouseEvent) {
  if (
    !inBrowser ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  const target = event.target;

  if (!(target instanceof Element)) {
    return;
  }

  const link = target.closest('a[href]');

  if (!(link instanceof HTMLAnchorElement)) {
    return;
  }

  if (link.target === '_blank' || link.hasAttribute('target') || link.hasAttribute('download')) {
    return;
  }

  const rawHref = (link.getAttribute('href') ?? '').trim();

  if (!rawHref) {
    return;
  }

  if (rawHref === '#') {
    event.preventDefault();
    return;
  }

  let resolvedUrl: URL;

  try {
    resolvedUrl = new URL(rawHref, window.location.href);
  } catch {
    return;
  }

  if (resolvedUrl.origin !== window.location.origin || !isHtmlRoutePath(resolvedUrl.pathname)) {
    return;
  }

  const targetHref = `${resolvedUrl.pathname}${resolvedUrl.search}${resolvedUrl.hash}`;

  if (!event.defaultPrevented) {
    event.preventDefault();
    void router.go(targetHref);
  }

  if (window.innerWidth <= 640) {
    closeAssistant();
  }
}

function renderAssistantMarkdown(message: UiMessage) {
  if (message.role === 'user') {
    return markdown.renderInline(message.content);
  }

  return markdown.render(message.content);
}

function isNearBottom(threshold = autoScrollBottomThresholdPx): boolean {
  const el = messagesEl.value;

  if (!el) {
    return true;
  }

  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

async function scrollToBottom(options: { force?: boolean; instant?: boolean } = {}) {
  if (!inBrowser) {
    return;
  }

  if (!options.force && !isNearBottom()) {
    return;
  }

  await nextTick();
  const el = messagesEl.value;

  if (!el) {
    return;
  }

  if (options.instant) {
    el.scrollTop = el.scrollHeight;
    return;
  }

  el.scrollTo({
    behavior: 'smooth',
    top: el.scrollHeight,
  });
}
</script>

<template>
  <div v-if="isEnabled" class="scs-assistant">
    <Teleport :to="target ?? 'body'" :disabled="!target">
      <button
        ref="opener"
        class="scs-assistant__toggle"
        type="button"
        :aria-label="isOpen ? '收起 SCSWiki 智能助手' : '打开 SCSWiki 智能助手'"
        aria-haspopup="dialog"
        title="SCSWiki 智能助手"
        :aria-expanded="isOpen"
        @click="toggleAssistant"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path
            d="M12 3a8 8 0 0 0-8 8v3.8L2.6 18A1 1 0 0 0 4 19.3l3.1-1.5A8 8 0 1 0 12 3Zm0 2a6 6 0 1 1-3.9 10.6l-.5-.4-1.8.9.8-1.9-.3-.5A6 6 0 0 1 12 5Zm-3 5.8a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm6 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Zm-3 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4Z"
          />
        </svg>
      </button>
    </Teleport>

    <Transition name="scs-assistant-panel">
      <section
        v-if="isOpen"
        class="scs-assistant__panel"
        role="dialog"
        aria-label="SCSWiki 智能助手"
        @keydown.esc.stop="!$event.isComposing && closeAssistant()"
      >
        <header class="scs-assistant__header">
          <strong>智能助手</strong>
          <button type="button" aria-label="关闭智能助手" title="关闭" @click="closeAssistant">
            ×
          </button>
        </header>

        <div
          ref="messagesEl"
          class="scs-assistant__messages"
          aria-live="polite"
          @click="handleMessagesClick"
        >
          <article
            v-for="message in messages"
            :key="message.id"
            class="scs-assistant__message"
            :class="`is-${message.role}`"
          >
            <div class="scs-assistant__content" v-html="renderAssistantMarkdown(message)" />

            <div v-if="message.warnings?.length" class="scs-assistant__warnings">
              <span v-for="warning in message.warnings" :key="warning">{{ warning }}</span>
            </div>

            <div v-if="message.sources?.length" class="scs-assistant__sources">
              <a
                v-for="source in message.sources"
                :key="source.url"
                :href="formatSourceHref(source.url)"
                :target="isExternalHttpHref(source.url) ? '_blank' : undefined"
                :rel="isExternalHttpHref(source.url) ? 'noopener noreferrer' : undefined"
              >
                <strong>{{ formatSourceTitle(source) }}</strong>
                <span>
                  {{ contentTypeLabels[source.content_type] ?? source.content_type }} ·
                  {{ statusLabels[source.status] ?? source.status }}
                </span>
              </a>
            </div>
          </article>

          <div v-if="isLoading" class="scs-assistant__loading">正在生成回答...</div>
        </div>

        <footer class="scs-assistant__footer">
          <form
            class="scs-assistant__form"
            :class="{ 'is-loading': isLoading }"
            @submit.prevent="sendMessage"
          >
            <textarea
              ref="question"
              v-model="input"
              maxlength="500"
              rows="2"
              aria-label="输入问题"
              aria-describedby="scs-assistant-privacy-note"
              placeholder="输入问题..."
              @compositionend="handleCompositionEnd"
              @keydown.enter.exact="handleInputEnter"
            />
            <button
              v-if="isLoading"
              type="button"
              class="scs-assistant__stop"
              aria-label="停止生成"
              title="停止生成"
              @click="stopGenerating"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
              </svg>
              <span>停止生成</span>
            </button>
            <button v-else type="submit" aria-label="发送" title="发送" :disabled="!input.trim()">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M3 20 21 12 3 4v6l10 2-10 2v6Z" />
              </svg>
            </button>
          </form>

          <p id="scs-assistant-privacy-note" class="scs-assistant__privacy-note">
            回答由 AI
            生成，提问内容会发往第三方大模型服务处理，请勿输入学号、身份证号、成绩或资助等个人隐私信息。
          </p>
        </footer>
      </section>
    </Transition>
  </div>
</template>

<style scoped>
.scs-assistant__footer {
  background: var(--scs-soft-bg);
  border-top: 1px solid var(--scs-line);
  display: grid;
}

.scs-assistant__footer .scs-assistant__form {
  border-top: 0;
  padding-bottom: 8px;
}

.scs-assistant__form.is-loading {
  grid-template-columns: minmax(0, 1fr) auto;
}

.scs-assistant__form button.scs-assistant__stop {
  background: var(--vp-c-bg);
  border-color: var(--scs-line);
  color: var(--scs-text);
  font-size: 12.5px;
  font-weight: 500;
  gap: 5px;
  padding: 0 11px;
  white-space: nowrap;
  width: auto;
}

.scs-assistant__form button.scs-assistant__stop svg {
  height: 15px;
  width: 15px;
}

.scs-assistant__form button.scs-assistant__stop:hover {
  background: var(--vp-c-brand-soft);
  border-color: var(--scs-active);
  color: var(--scs-active);
}

.scs-assistant__privacy-note {
  color: var(--scs-muted);
  font-size: 11.5px;
  line-height: 1.45;
  margin: 0;
  padding: 0 12px 10px;
}
</style>
