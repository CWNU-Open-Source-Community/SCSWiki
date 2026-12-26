<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  validateCommunityMarkdownAsync,
  type ExplainedMarkdownIssue,
} from '../../api/markdown-check';
import { renderSafeMarkdown } from '../../api/safe-links';
import DiffView from './DiffView.vue';

export type HeadingConstraint = 'h2-h3' | 'h3-only';

const props = withDefaults(
  defineProps<{
    id: string;
    name?: string;
    modelValue: string;
    baseline?: string;
    showDiff?: boolean;
    eventPage?: boolean;
    allowedHeadings?: HeadingConstraint;
    placeholder?: string;
    rows?: number;
    minLength?: number;
    maxLength?: number;
    disabled?: boolean;
    describedBy?: string;
    invalid?: boolean;
    diffLabel?: string;
  }>(),
  {
    baseline: '',
    showDiff: false,
    eventPage: false,
    placeholder: '支持标准 Markdown 语法（标题、列表、代码块与数学公式）…',
    rows: 10,
    disabled: false,
    invalid: false,
    diffLabel: 'Markdown 正文修改对比',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string];
  blur: [issues: ExplainedMarkdownIssue[]];
  issuesChange: [issues: ExplainedMarkdownIssue[]];
}>();

type EditorTab = 'edit' | 'preview' | 'diff';

const activeTab = ref<EditorTab>('edit');
const checking = ref(false);
const issues = ref<ExplainedMarkdownIssue[]>([]);
let checkSeq = 0;

const hasDiffTab = computed(() => props.showDiff || props.baseline.length > 0);
const charCount = computed(() => props.modelValue.trim().length);
const safePreviewHtml = computed(() =>
  props.modelValue.trim().length > 0 ? renderSafeMarkdown(props.modelValue) : '',
);

function collectHeadingIssues(
  markdown: string,
  constraint?: HeadingConstraint,
): ExplainedMarkdownIssue[] {
  if (!constraint || !markdown.trim()) return [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: ExplainedMarkdownIssue[] = [];
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? '';
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch?.[1]) {
      const markerChar = fenceMatch[1][0]!;
      if (!activeFence) {
        activeFence = fenceMatch[1];
      } else if (activeFence[0] === markerChar && fenceMatch[1].length >= activeFence.length) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) continue;

    const headingMatch = /^ {0,3}(#{1,6})\s+(.+)$/.exec(rawLine);
    if (!headingMatch?.[1]) continue;
    const level = headingMatch[1].length;

    if (constraint === 'h3-only' && level !== 3) {
      out.push({
        rule: 'heading-level',
        line: i + 1,
        excerpt: rawLine.trim().slice(0, 80),
        message: '问答回答内仅允许使用 ### 三级小标题（一级与二级标题由系统自动生成）',
      });
    } else if (constraint === 'h2-h3' && (level < 2 || level > 3)) {
      out.push({
        rule: 'heading-level',
        line: i + 1,
        excerpt: rawLine.trim().slice(0, 80),
        message: '正文仅允许使用 ## 二级与 ### 三级小标题，请勿使用 # 一级标题或四级以下标题',
      });
    }
  }

  return out;
}

async function runCheck(): Promise<ExplainedMarkdownIssue[]> {
  const text = props.modelValue;
  if (!text.trim()) {
    issues.value = [];
    emit('issuesChange', []);
    return [];
  }

  const seq = ++checkSeq;
  checking.value = true;
  try {
    const [securityIssues, headingIssues] = await Promise.all([
      validateCommunityMarkdownAsync(text, props.baseline, {
        eventPage: props.eventPage,
      }),
      Promise.resolve(collectHeadingIssues(text, props.allowedHeadings)),
    ]);

    const merged = [...securityIssues, ...headingIssues].sort((a, b) => a.line - b.line);
    if (seq === checkSeq) {
      issues.value = merged;
      emit('issuesChange', merged);
    }
    return merged;
  } finally {
    if (seq === checkSeq) {
      checking.value = false;
    }
  }
}

watch(
  () => [props.baseline, props.eventPage, props.allowedHeadings] as const,
  () => {
    if (issues.value.length > 0 && props.modelValue.trim()) {
      void runCheck();
    }
  },
);

watch(hasDiffTab, (enabled) => {
  if (!enabled && activeTab.value === 'diff') {
    activeTab.value = 'edit';
  }
});

function handleInput(event: Event): void {
  const target = event.target as HTMLTextAreaElement;
  emit('update:modelValue', target.value);
}

async function handleBlur(): Promise<void> {
  const found = await runCheck();
  emit('blur', found);
}

function selectTab(tab: EditorTab): void {
  activeTab.value = tab;
  if (tab !== 'edit' && props.modelValue.trim()) {
    void runCheck();
  }
}

defineExpose({
  runCheck,
  issues,
});
</script>

<template>
  <div class="scs-md-editor" :class="{ 'has-issues': issues.length > 0 || invalid }">
    <div class="scs-md-editor__toolbar">
      <div class="scs-segmented scs-md-editor__tabs" role="tablist" aria-label="编辑器视图切换">
        <button
          type="button"
          role="tab"
          class="scs-segmented__item"
          :class="{ 'is-active': activeTab === 'edit' }"
          :aria-selected="activeTab === 'edit' ? 'true' : 'false'"
          @click="selectTab('edit')"
        >
          编辑
        </button>
        <button
          type="button"
          role="tab"
          class="scs-segmented__item"
          :class="{ 'is-active': activeTab === 'preview' }"
          :aria-selected="activeTab === 'preview' ? 'true' : 'false'"
          @click="selectTab('preview')"
        >
          预览
        </button>
        <button
          v-if="hasDiffTab"
          type="button"
          role="tab"
          class="scs-segmented__item"
          :class="{ 'is-active': activeTab === 'diff' }"
          :aria-selected="activeTab === 'diff' ? 'true' : 'false'"
          @click="selectTab('diff')"
        >
          修改对比
        </button>
      </div>

      <div class="scs-md-editor__meta scs-tabular">
        <span v-if="checking" class="scs-md-editor__checking">正在校验语法…</span>
        <span>
          {{ charCount }}
          <template v-if="maxLength"> / {{ maxLength }}</template>
          字
          <template v-if="minLength">（至少 {{ minLength }} 字）</template>
        </span>
      </div>
    </div>

    <div v-show="activeTab === 'edit'" class="scs-md-editor__pane">
      <textarea
        :id="id"
        :name="name || id"
        :value="modelValue"
        :rows="rows"
        :placeholder="placeholder"
        :maxlength="maxLength"
        :disabled="disabled"
        :aria-describedby="describedBy"
        :aria-invalid="invalid || issues.length > 0 ? 'true' : 'false'"
        class="scs-textarea scs-md-editor__textarea"
        @input="handleInput"
        @blur="handleBlur"
      />
    </div>

    <div
      v-if="activeTab === 'preview'"
      class="scs-md-editor__preview"
      aria-label="Markdown 安全预览"
    >
      <p v-if="!safePreviewHtml" class="scs-md-editor__empty">暂无内容可预览，请先在编辑区输入。</p>
      <!-- F3.11: Sole permitted v-html call, strictly fed by renderSafeMarkdown() -->
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div v-else class="scs-md-editor__rendered" v-html="safePreviewHtml" />
    </div>

    <div v-if="activeTab === 'diff' && hasDiffTab" class="scs-md-editor__diff">
      <DiffView
        :before="baseline"
        :after="modelValue"
        :label="diffLabel"
        before-title="页面当前源文"
        after-title="本次拟提交修改"
      />
    </div>

    <div v-if="issues.length > 0" class="scs-md-issues" role="status" aria-live="polite">
      <p class="scs-md-issues__title">
        发现 {{ issues.length }} 处 Markdown 安全或排版规范问题，请修改后再提交：
      </p>
      <ul class="scs-md-issues__list" role="list">
        <li
          v-for="(issue, idx) in issues"
          :key="`${issue.rule}-${issue.line}-${idx}`"
          class="scs-md-issues__item"
        >
          <span class="scs-md-issues__line scs-mono">第 {{ issue.line }} 行</span>
          <span class="scs-md-issues__msg">{{ issue.message }}</span>
          <code v-if="issue.excerpt" class="scs-md-issues__excerpt">{{ issue.excerpt }}</code>
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.scs-md-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.scs-md-editor__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-md-editor__meta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--scs-text-subtle);
}

.scs-md-editor__checking {
  color: var(--scs-brand);
  font-weight: 550;
}

.scs-md-editor__textarea {
  font-family: var(--scs-font-mono);
  font-size: 13.5px;
  line-height: 1.65;
  min-height: 180px;
}

.scs-md-editor__preview {
  min-height: 180px;
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  color: var(--scs-text-primary);
  font-size: 14px;
  line-height: 1.68;
  overflow-wrap: anywhere;
}

.scs-md-editor__empty {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 13.5px !important;
}

.scs-md-editor__rendered :deep(h1),
.scs-md-editor__rendered :deep(h2),
.scs-md-editor__rendered :deep(h3) {
  margin: 14px 0 8px;
  padding: 0;
  border: 0;
  font-weight: 640;
  line-height: 1.38;
}

.scs-md-editor__rendered :deep(h2) {
  font-size: 17px;
}

.scs-md-editor__rendered :deep(h3) {
  font-size: 15px;
}

.scs-md-editor__rendered :deep(p) {
  margin: 8px 0;
}

.scs-md-editor__rendered :deep(pre) {
  padding: 10px 12px;
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-soft);
  border: 1px solid var(--scs-line);
  overflow-x: auto;
  font-family: var(--scs-font-mono);
  font-size: 12.5px;
}

.scs-md-issues {
  padding: 12px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
}

.scs-md-issues__title {
  margin: 0 0 8px !important;
  color: var(--scs-danger-text) !important;
  font-size: 13px !important;
  font-weight: 620 !important;
  line-height: 1.45 !important;
}

.scs-md-issues__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-md-issues__item {
  margin: 0 !important;
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-size: 12.5px;
  line-height: 1.5;
}

.scs-md-issues__line {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--scs-danger-border);
  background: var(--scs-bg-page);
  color: var(--scs-danger-text);
  font-size: 11.5px;
  font-weight: 600;
}

.scs-md-issues__msg {
  font-weight: 550;
}

.scs-md-issues__excerpt {
  padding: 1px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--scs-bg-page) 75%, transparent);
  color: var(--scs-danger-text);
  font-family: var(--scs-font-mono);
  font-size: 12px;
  max-width: 100%;
  overflow-wrap: anywhere;
}

@media (max-width: 760px) {
  .scs-md-editor__textarea {
    font-size: max(16px, 1em);
  }
}
</style>
