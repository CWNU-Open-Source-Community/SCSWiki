<script lang="ts">
export type ParsedPageHeading = {
  level: 2 | 3;
  id: string;
  text: string;
  startLine: number;
  endLine: number;
};

export type PageSourceLoadedPayload = {
  pagePath: string;
  relPath: string;
  title: string;
  category: string;
  baseCommit: string;
  baseSha256: string;
  baseBody: string;
  frontMatterRaw: string;
  headings: ParsedPageHeading[];
};

export type PageSourcePickerState = {
  loading: boolean;
  ready: boolean;
  blocked: boolean;
  error: string | null;
};

export function normalizeIncomingPagePath(raw: string): { pagePath: string; hashAnchor: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { pagePath: '', hashAnchor: '' };

  const [beforeHash = '', rawHash = ''] = trimmed.split('#', 2);
  let pathPart = beforeHash.trim().split('?', 1)[0] ?? '';
  if (!pathPart) return { pagePath: '', hashAnchor: rawHash.trim() };

  if (!pathPart.startsWith('/')) {
    pathPart = `/${pathPart}`;
  }
  pathPart = pathPart.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '');

  let decodedAnchor = rawHash.trim();
  if (decodedAnchor) {
    try {
      decodedAnchor = decodeURIComponent(decodedAnchor);
    } catch {
      // Keep raw hash if malformed percent encoding.
    }
  }
  return { pagePath: pathPart, hashAnchor: decodedAnchor };
}

export function splitFrontMatterAndBody(rawText: string): {
  frontMatterRaw: string;
  body: string;
  category: string;
} {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { frontMatterRaw: '', body: normalized.trim(), category: '' };
  }

  const lines = normalized.split('\n');
  let closingIndex = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === '---') {
      closingIndex = i;
      break;
    }
  }

  if (closingIndex === -1) {
    return { frontMatterRaw: '', body: normalized.trim(), category: '' };
  }

  const fmLines = lines.slice(0, closingIndex + 1);
  const frontMatterRaw = fmLines.join('\n');
  let category = '';
  for (const line of fmLines) {
    const match = /^category:\s*['"]?([a-z0-9-]+)['"]?\s*$/i.exec(line.trim());
    if (match?.[1]) {
      category = match[1].toLowerCase();
      break;
    }
  }

  const rawBody = lines
    .slice(closingIndex + 1)
    .join('\n')
    .replace(/^\n+/, '')
    .trimEnd();
  return {
    frontMatterRaw,
    body: rawBody,
    category,
  };
}

export function parseMarkdownHeadings(body: string): ParsedPageHeading[] {
  if (!body) return [];
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const rawHeadings: Array<{ level: 2 | 3; id: string; text: string; startLine: number }> = [];
  const seenIds = new Map<string, number>();
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch?.[1]) {
      const ch = fenceMatch[1][0]!;
      if (!activeFence) {
        activeFence = fenceMatch[1];
      } else if (activeFence[0] === ch && fenceMatch[1].length >= activeFence.length) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) continue;

    const match = /^ {0,3}(#{2,3})\s+(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) continue;

    const level = match[1].length as 2 | 3;
    const rawContent = match[2].trim();
    const explicitIdMatch = /\s*\{#([^\s{}]+)\}\s*$/.exec(rawContent);
    const cleanText = rawContent
      .replace(/\s*\{#[^\s{}]+\}\s*$/, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[*_~]/g, '')
      .trim();

    let baseId = explicitIdMatch?.[1] ?? '';
    if (!baseId) {
      baseId = cleanText
        .replace(/[（）]/gu, ' ')
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    }
    if (!baseId) {
      baseId = `section-${i + 1}`;
    }

    const count = seenIds.get(baseId) ?? 0;
    seenIds.set(baseId, count + 1);
    const uniqueId = count === 0 ? baseId : `${baseId}-${count}`;

    rawHeadings.push({
      level,
      id: uniqueId.slice(0, 120),
      text: cleanText || uniqueId,
      startLine: i,
    });
  }

  return rawHeadings.map((heading, idx) => {
    let endLine = lines.length;
    for (let next = idx + 1; next < rawHeadings.length; next += 1) {
      if (rawHeadings[next]!.level <= heading.level) {
        endLine = rawHeadings[next]!.startLine;
        break;
      }
    }
    return {
      ...heading,
      endLine,
    };
  });
}
</script>

<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { pagePathOfDocFile, pagePathSchema } from '@scswiki/shared/contracts/submissions';
import { withSiteBase } from '../../api/base';
import FieldRow from './FieldRow.vue';

type ManifestPageEntry = {
  sha256: string;
  bytes: number;
  title: string;
};

type ManifestPayload = {
  version: number;
  commit: string;
  pages: Record<string, ManifestPageEntry>;
};

type PageOption = {
  pagePath: string;
  relPath: string;
  title: string;
  sha256: string;
};

const props = withDefaults(
  defineProps<{
    pagePath: string;
    anchor?: string;
    disabled?: boolean;
    pageError?: string;
    anchorError?: string;
    showFrontMatter?: boolean;
    pageId?: string;
    anchorId?: string;
  }>(),
  {
    anchor: '',
    disabled: false,
    showFrontMatter: false,
    pageId: 'pagePath',
    anchorId: 'anchor',
  },
);

const emit = defineEmits<{
  'update:pagePath': [value: string];
  'update:anchor': [value: string];
  loaded: [payload: PageSourceLoadedPayload];
  stateChange: [state: PageSourcePickerState];
}>();

const uid = useId();
const searchInputId = `scs-page-filter-${uid}`;

const searchQuery = ref('');
const manifestRef = ref<ManifestPayload | null>(null);
const loadingManifest = ref(false);
const loadingPage = ref(false);
const loadError = ref<string | null>(null);
const hashMismatch = ref(false);
const frontMatterRaw = ref('');
const headings = ref<ParsedPageHeading[]>([]);
let activeFetchSeq = 0;

const allOptions = computed<PageOption[]>(() => {
  const manifest = manifestRef.value;
  if (!manifest) return [];

  const list: PageOption[] = [];
  for (const [relPath, entry] of Object.entries(manifest.pages)) {
    const candidatePath = pagePathOfDocFile(relPath);
    if (!pagePathSchema.safeParse(candidatePath).success) {
      continue;
    }
    list.push({
      pagePath: candidatePath,
      relPath,
      title: entry.title || candidatePath,
      sha256: entry.sha256,
    });
  }
  return list.sort((a, b) => a.pagePath.localeCompare(b.pagePath));
});

const filteredOptions = computed<PageOption[]>(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return allOptions.value;

  return allOptions.value.filter(
    (opt) =>
      opt.pagePath === props.pagePath ||
      opt.title.toLowerCase().includes(q) ||
      opt.pagePath.toLowerCase().includes(q),
  );
});

async function computeSha256HexFromBuffer(buffer: ArrayBuffer): Promise<string | null> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

function updateState(state: PageSourcePickerState): void {
  emit('stateChange', state);
}

async function fetchJsonManifest(noStore = false): Promise<ManifestPayload> {
  const res = await fetch(withSiteBase('/page-source/manifest.json'), {
    cache: noStore ? 'no-store' : 'default',
  });
  if (!res.ok) {
    throw new Error(`无法加载页面源文清单（HTTP ${res.status}）`);
  }
  const data = (await res.json()) as Partial<ManifestPayload>;
  if (!data || typeof data.commit !== 'string' || !data.pages || typeof data.pages !== 'object') {
    throw new Error('页面源文清单格式异常');
  }
  return {
    version: typeof data.version === 'number' ? data.version : 1,
    commit: data.commit,
    pages: data.pages as Record<string, ManifestPageEntry>,
  };
}

async function fetchRawSourceBuffer(relPath: string, noStore = false): Promise<ArrayBuffer> {
  const encodedRel = relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const res = await fetch(withSiteBase(`/page-source/${encodedRel}`), {
    cache: noStore ? 'no-store' : 'default',
  });
  if (!res.ok) {
    throw new Error(`无法读取该页面的原始 Markdown 源文（HTTP ${res.status}）`);
  }
  return res.arrayBuffer();
}

function matchAnchorOption(rawAnchor: string, list: ParsedPageHeading[]): string {
  const trimmed = rawAnchor.trim().replace(/^#/, '');
  if (!trimmed) return '';
  const direct = list.find(
    (h) =>
      h.id === trimmed ||
      `_${h.id}` === trimmed ||
      h.id === trimmed.replace(/^_/, '') ||
      h.text === trimmed,
  );
  return direct ? direct.id : '';
}

async function loadSelectedPageSource(targetPath: string, forceNoStore = false): Promise<void> {
  const normalizedTarget = normalizeIncomingPagePath(targetPath).pagePath;
  if (!normalizedTarget) {
    frontMatterRaw.value = '';
    headings.value = [];
    loadError.value = null;
    hashMismatch.value = false;
    updateState({ loading: false, ready: false, blocked: false, error: null });
    return;
  }

  const seq = ++activeFetchSeq;
  loadingPage.value = true;
  loadError.value = null;
  hashMismatch.value = false;
  updateState({ loading: true, ready: false, blocked: false, error: null });

  try {
    if (!manifestRef.value || forceNoStore) {
      manifestRef.value = await fetchJsonManifest(forceNoStore);
    }
    if (seq !== activeFetchSeq) return;

    const option = allOptions.value.find((opt) => opt.pagePath === normalizedTarget);
    if (!option) {
      loadError.value = `未在可修订清单中找到页面“${normalizedTarget}”，请从列表中选择。`;
      frontMatterRaw.value = '';
      headings.value = [];
      updateState({ loading: false, ready: false, blocked: false, error: loadError.value });
      return;
    }

    let buffer = await fetchRawSourceBuffer(option.relPath, forceNoStore);
    if (seq !== activeFetchSeq) return;

    let expectedSha = manifestRef.value.pages[option.relPath]?.sha256 ?? '';
    let computedSha = await computeSha256HexFromBuffer(buffer);
    if (seq !== activeFetchSeq) return;

    // F4.7: On SHA-256 mismatch, refetch BOTH manifest and raw file once with cache: 'no-store'.
    if (computedSha !== null && computedSha !== expectedSha) {
      const freshManifest = await fetchJsonManifest(true);
      if (seq !== activeFetchSeq) return;
      manifestRef.value = freshManifest;
      expectedSha = freshManifest.pages[option.relPath]?.sha256 ?? '';
      buffer = await fetchRawSourceBuffer(option.relPath, true);
      if (seq !== activeFetchSeq) return;
      computedSha = await computeSha256HexFromBuffer(buffer);
      if (seq !== activeFetchSeq) return;

      if (computedSha !== null && computedSha !== expectedSha) {
        hashMismatch.value = true;
        loadError.value = '页面刚刚更新，请刷新后再试。';
        frontMatterRaw.value = '';
        headings.value = [];
        updateState({
          loading: false,
          ready: false,
          blocked: true,
          error: '页面刚刚更新，请刷新后再试。',
        });
        return;
      }
    }

    const finalSha256 = computedSha ?? expectedSha;
    const rawText = new TextDecoder('utf-8').decode(buffer);
    const split = splitFrontMatterAndBody(rawText);
    const parsedHeadings = parseMarkdownHeadings(split.body);
    const fallbackCategory = normalizedTarget.split('/').filter(Boolean)[0] ?? '';
    const category = split.category || fallbackCategory;

    frontMatterRaw.value = split.frontMatterRaw;
    headings.value = parsedHeadings;

    if (props.anchor) {
      const matched = matchAnchorOption(props.anchor, parsedHeadings);
      if (matched && matched !== props.anchor) {
        emit('update:anchor', matched);
      } else if (!matched && !parsedHeadings.some((h) => h.id === props.anchor)) {
        emit('update:anchor', '');
      }
    }

    updateState({ loading: false, ready: true, blocked: false, error: null });
    emit('loaded', {
      pagePath: normalizedTarget,
      relPath: option.relPath,
      title: option.title,
      category,
      baseCommit: manifestRef.value.commit,
      baseSha256: finalSha256,
      baseBody: split.body,
      frontMatterRaw: split.frontMatterRaw,
      headings: parsedHeadings,
    });
  } catch (err) {
    if (seq !== activeFetchSeq) return;
    const message = err instanceof Error ? err.message : '加载页面源文失败，请稍后重试。';
    loadError.value = message;
    updateState({ loading: false, ready: false, blocked: false, error: message });
  } finally {
    if (seq === activeFetchSeq) {
      loadingPage.value = false;
    }
  }
}

async function initManifest(): Promise<void> {
  if (typeof window === 'undefined') return;
  loadingManifest.value = true;
  loadError.value = null;
  try {
    manifestRef.value = await fetchJsonManifest(false);
    if (props.pagePath) {
      const { pagePath: cleanPath, hashAnchor } = normalizeIncomingPagePath(props.pagePath);
      if (cleanPath !== props.pagePath) {
        emit('update:pagePath', cleanPath);
      }
      if (hashAnchor && !props.anchor) {
        emit('update:anchor', hashAnchor);
      }
      await loadSelectedPageSource(cleanPath);
    }
  } catch (err) {
    loadError.value = err instanceof Error ? err.message : '无法加载可编辑页面列表，请稍后重试。';
    updateState({ loading: false, ready: false, blocked: false, error: loadError.value });
  } finally {
    loadingManifest.value = false;
  }
}

onMounted(() => {
  void initManifest();
});

watch(
  () => props.pagePath,
  (nextPath, prevPath) => {
    if (typeof window === 'undefined') return;
    const { pagePath: cleanNext, hashAnchor } = normalizeIncomingPagePath(nextPath);
    if (cleanNext !== nextPath) {
      emit('update:pagePath', cleanNext);
      if (hashAnchor && !props.anchor) {
        emit('update:anchor', hashAnchor);
      }
      return;
    }
    if (cleanNext !== prevPath) {
      void loadSelectedPageSource(cleanNext);
    }
  },
);

watch(
  () => props.anchor,
  (nextAnchor) => {
    if (!nextAnchor || headings.value.length === 0) return;
    const matched = matchAnchorOption(nextAnchor, headings.value);
    if (matched && matched !== nextAnchor) {
      emit('update:anchor', matched);
    }
  },
);

function handlePageSelect(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:anchor', '');
  emit('update:pagePath', value);
}

function handleAnchorSelect(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  emit('update:anchor', value);
}

function retryLoad(): void {
  if (props.pagePath) {
    void loadSelectedPageSource(props.pagePath, true);
  } else {
    void initManifest();
  }
}

defineExpose({
  reload: retryLoad,
  headings,
});
</script>

<template>
  <div class="scs-page-picker">
    <div class="scs-page-picker__grid">
      <FieldRow
        :id="pageId"
        label="目标页面"
        required
        help="支持按中文标题或路径（如 /start/faq）快速筛选"
        :error="pageError"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-page-picker__controls">
            <label :for="searchInputId" class="scs-visually-hidden">筛选页面标题或路径</label>
            <input
              :id="searchInputId"
              v-model="searchQuery"
              type="search"
              class="scs-input scs-page-picker__filter"
              placeholder="输入关键词筛选页面（如：转专业、新生、/start/faq）"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              :disabled="disabled || loadingManifest"
            />
            <select
              :id="id"
              :name="pageId"
              :value="pagePath"
              class="scs-select"
              :disabled="disabled || loadingManifest"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @change="handlePageSelect"
            >
              <option value="">
                {{
                  loadingManifest
                    ? '正在加载知识库页面清单…'
                    : `请选择要操作的页面（共 ${filteredOptions.length} 页）`
                }}
              </option>
              <option v-for="opt in filteredOptions" :key="opt.pagePath" :value="opt.pagePath">
                {{ opt.title }}（{{ opt.pagePath }}）
              </option>
            </select>
          </div>
        </template>
      </FieldRow>

      <FieldRow
        :id="anchorId"
        label="所在小节"
        help="可选，用于快速定位到页面内具体章节"
        :error="anchorError"
      >
        <template #default="{ id, describedBy, invalid }">
          <select
            :id="id"
            :name="anchorId"
            :value="anchor"
            class="scs-select"
            :disabled="disabled || !pagePath || loadingPage || headings.length === 0"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @change="handleAnchorSelect"
          >
            <option value="">
              {{
                !pagePath
                  ? '请先选择目标页面'
                  : loadingPage
                    ? '正在解析页面章节…'
                    : headings.length === 0
                      ? '不限定小节（当前页无子标题）'
                      : '不限定小节（针对整页）'
              }}
            </option>
            <option v-for="h in headings" :key="h.id" :value="h.id">
              {{ h.level === 3 ? '　└ ' : '' }}{{ h.text }}
            </option>
          </select>
        </template>
      </FieldRow>
    </div>

    <div v-if="loadingPage" class="scs-page-picker__status" role="status">
      正在拉取并校验页面原始 Markdown 源文（SHA-256）…
    </div>

    <div
      v-if="loadError"
      class="scs-page-picker__alert"
      :class="{ 'is-mismatch': hashMismatch }"
      role="alert"
    >
      <span>{{ loadError }}</span>
      <button type="button" class="scs-btn scs-btn--secondary" @click="retryLoad">
        刷新获取最新源文
      </button>
    </div>

    <details v-if="showFrontMatter && frontMatterRaw && !loadError" class="scs-page-picker__fm">
      <summary class="scs-page-picker__fm-summary">
        查看只读页面元数据（Front Matter，此区块由维护组管理，不可编辑）
      </summary>
      <pre class="scs-page-picker__fm-code">{{ frontMatterRaw }}</pre>
    </details>
  </div>
</template>

<style scoped>
.scs-page-picker {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-block-end: 18px;
  min-width: 0;
}

.scs-page-picker__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.scs-page-picker__grid :deep(.scs-field-row) {
  margin-block-end: 0;
}

.scs-page-picker__controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-page-picker__status {
  padding: 10px 12px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 13px;
}

.scs-page-picker__alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 12px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 13.5px;
  font-weight: 550;
}

.scs-page-picker__fm {
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-soft);
  overflow: hidden;
}

.scs-page-picker__fm-summary {
  padding: 9px 14px;
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
  user-select: none;
}

.scs-page-picker__fm-summary:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: -2px;
}

.scs-page-picker__fm-code {
  margin: 0 !important;
  padding: 10px 14px !important;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-mono);
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 760px) {
  .scs-page-picker__grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
