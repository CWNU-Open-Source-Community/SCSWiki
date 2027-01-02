<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import type { PayloadOf } from '@scswiki/shared/contracts/submissions';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import {
  validateCommunityMarkdownAsync,
  type ExplainedMarkdownIssue,
} from '../../api/markdown-check';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import { useSubmissionDraft } from '../composables/useSubmissionDraft';
import FieldRow from '../ui/FieldRow.vue';
import FormShell from '../ui/FormShell.vue';
import FormTypeTabs from '../ui/FormTypeTabs.vue';
import PageSourcePicker, {
  normalizeIncomingPagePath,
  type PageSourceLoadedPayload,
  type PageSourcePickerState,
  type ParsedPageHeading,
} from '../ui/PageSourcePicker.vue';
import StateBlock from '../ui/StateBlock.vue';

const ISSUE_OPTIONS: ReadonlyArray<{
  value: PayloadOf<'quick_fix'>['issue'];
  label: string;
}> = [
  { value: 'typo', label: '错别字' },
  { value: 'outdated', label: '内容过期' },
  { value: 'broken_link', label: '链接失效' },
  { value: 'wrong_fact', label: '内容有误' },
  { value: 'other', label: '其他' },
];

const FIELD_LABELS: Record<string, string> = {
  pagePath: '目标页面',
  anchor: '所在小节',
  issue: '问题类型',
  quote: '原文摘录',
  replacement: '建议改为',
  comment: '纠错说明',
  referenceUrl: '参考或替换链接',
  note: '给审核员的说明',
  confirmPrivacy: '个人信息脱敏确认',
  confirmLicense: 'CC BY-SA 4.0 协议确认',
};

const uid = useId();
const sourceBoxId = `scs-source-preview-${uid}`;

const session = useSession();
const query = useQueryParams(['path', 'anchor', 'draft'] as const);

function initialPathFromQuery(): { pagePath: string; anchor?: string } {
  const { pagePath, hashAnchor } = normalizeIncomingPagePath(query.values.value.path);
  const queryAnchor = query.values.value.anchor.trim() || hashAnchor;
  return {
    pagePath,
    ...(queryAnchor ? { anchor: queryAnchor } : {}),
  };
}

function createInitialPayload(): PayloadOf<'quick_fix'> {
  const init = initialPathFromQuery();
  return {
    type: 'quick_fix',
    pagePath: init.pagePath,
    anchor: init.anchor,
    issue: 'typo',
    baseCommit: '',
    baseSha256: '',
    quote: undefined,
    replacement: undefined,
    comment: '',
    referenceUrl: undefined,
    note: undefined,
  };
}

const contextKey = computed(() => {
  const { pagePath } = normalizeIncomingPagePath(query.values.value.path);
  return pagePath || 'new';
});

const draft = useSubmissionDraft({
  type: 'quick_fix',
  contextKey,
  initial: createInitialPayload,
});

const sourcePreviewRef = ref<HTMLTextAreaElement | null>(null);
const baseBody = ref('');
const headings = ref<ParsedPageHeading[]>([]);
const showFullPageSource = ref(false);
const pickerState = ref<PageSourcePickerState>({
  loading: false,
  ready: false,
  blocked: false,
  error: null,
});
const selectionFeedback = ref<string | null>(null);
const replacementIssues = ref<ExplainedMarkdownIssue[]>([]);

const confirmPrivacy = ref(false);
const confirmLicense = ref(false);
const submitting = ref(false);
const cooldownSeconds = ref(0);
const actionError = ref<string | null>(null);
const loginRequiredBanner = ref(false);
const submittedResult = ref<SubmissionDetail | null>(null);

const isEventPage = computed(() => draft.value.value.pagePath.startsWith('/events/'));

const anchorValue = computed<string>({
  get: () => draft.value.value.anchor ?? '',
  set: (val) => {
    const clean = val.trim();
    if (clean) draft.value.value.anchor = clean;
    else delete draft.value.value.anchor;
    showFullPageSource.value = false;
    draft.clearFieldError('anchor');
  },
});

// F4.5: quote and replacement are exact source text and MUST NOT be trimmed!
// When empty string, store undefined so optional Zod refinements work properly.
const quoteValue = computed<string>({
  get: () => draft.value.value.quote ?? '',
  set: (val) => {
    if (val.length > 0) draft.value.value.quote = val;
    else delete draft.value.value.quote;
    draft.clearFieldError('quote');
  },
});

const replacementValue = computed<string>({
  get: () => draft.value.value.replacement ?? '',
  set: (val) => {
    if (val.length > 0) draft.value.value.replacement = val;
    else delete draft.value.value.replacement;
    draft.clearFieldError('replacement');
  },
});

const referenceUrlValue = computed<string>({
  get: () => draft.value.value.referenceUrl ?? '',
  set: (val) => {
    const clean = val.trim();
    if (clean) draft.value.value.referenceUrl = clean;
    else delete draft.value.value.referenceUrl;
    draft.clearFieldError('referenceUrl');
  },
});

const noteValue = computed<string>({
  get: () => draft.value.value.note ?? '',
  set: (val) => {
    draft.value.value.note = val ? val : undefined;
    draft.clearFieldError('note');
  },
});

const selectedSectionHeading = computed<ParsedPageHeading | null>(() => {
  const activeAnchor = draft.value.value.anchor;
  if (!activeAnchor) return null;
  return headings.value.find((h) => h.id === activeAnchor) ?? null;
});

const displayedSourceText = computed<string>(() => {
  if (!baseBody.value) return '';
  if (!showFullPageSource.value && selectedSectionHeading.value) {
    const lines = baseBody.value.split('\n');
    return lines
      .slice(selectedSectionHeading.value.startLine, selectedSectionHeading.value.endLine)
      .join('\n');
  }
  return baseBody.value;
});

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, pos);
    if (found === -1) break;
    count += 1;
    pos = found + Math.max(1, needle.length);
  }
  return count;
}

const quoteMatchStats = computed(() => {
  const q = quoteValue.value;
  if (!q || !baseBody.value) return null;
  const fullCount = countOccurrences(baseBody.value, q);
  const scopeCount = selectedSectionHeading.value
    ? countOccurrences(displayedSourceText.value, q)
    : fullCount;
  return {
    fullCount,
    scopeCount,
    scoped: Boolean(selectedSectionHeading.value && !showFullPageSource.value),
  };
});

watch(
  () => [query.values.value.path, query.values.value.anchor] as const,
  ([nextPath, nextAnchor]) => {
    if (query.values.value.draft) return;
    const { pagePath, hashAnchor } = normalizeIncomingPagePath(nextPath);
    if (pagePath && pagePath !== draft.value.value.pagePath) {
      draft.value.value.pagePath = pagePath;
    }
    const resolvedAnchor = nextAnchor.trim() || hashAnchor;
    if (resolvedAnchor && resolvedAnchor !== (draft.value.value.anchor ?? '')) {
      draft.value.value.anchor = resolvedAnchor;
    }
  },
);

function handlePagePathChange(nextPath: string): void {
  const prevPath = draft.value.value.pagePath;
  draft.value.value.pagePath = nextPath;
  draft.clearFieldError('pagePath');
  if (nextPath !== prevPath) {
    selectionFeedback.value = null;
    replacementIssues.value = [];
  }
}

function handleSourceLoaded(info: PageSourceLoadedPayload): void {
  baseBody.value = info.baseBody;
  headings.value = info.headings;
  draft.value.value.baseCommit = info.baseCommit;
  draft.value.value.baseSha256 = info.baseSha256;
}

function fillQuoteFromSelection(): void {
  selectionFeedback.value = null;
  const el = sourcePreviewRef.value;
  let picked = '';

  if (el && el.selectionEnd > el.selectionStart) {
    picked = el.value.slice(el.selectionStart, el.selectionEnd);
  } else if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
    picked = window.getSelection()?.toString() ?? '';
  }

  if (!picked) {
    selectionFeedback.value = '请先用鼠标或键盘在上方只读源文框内划选需要纠正的原文片段。';
    return;
  }

  if (picked.length > 500) {
    quoteValue.value = picked.slice(0, 500);
    selectionFeedback.value =
      '所选片段超过 500 字上限，已自动截取前 500 个字符；大段修改建议改用“修订现有词条”。';
    return;
  }

  quoteValue.value = picked;
  selectionFeedback.value = '已填入所选原文。';
}

async function checkReplacementMarkdown(): Promise<ExplainedMarkdownIssue[]> {
  const rep = draft.value.value.replacement;
  if (!rep) {
    replacementIssues.value = [];
    return [];
  }
  const found = await validateCommunityMarkdownAsync(rep, draft.value.value.quote ?? '', {
    eventPage: isEventPage.value,
  });
  replacementIssues.value = found;
  return found;
}

async function handleReplacementBlur(): Promise<void> {
  draft.validateField('replacement');
  const found = await checkReplacementMarkdown();
  if (found.length > 0) {
    draft.setFieldErrors({
      replacement: `修改后内容存在格式或安全问题：${found[0]!.message}`,
    });
  }
}

function checkQuickFixCustomRules(): Record<string, string> {
  const custom: Record<string, string> = {};
  const payload = draft.value.value;

  if (pickerState.value.blocked) {
    custom.pagePath = pickerState.value.error || '页面刚刚更新，请刷新后再试。';
  } else if (pickerState.value.loading) {
    custom.pagePath = '正在拉取并校验页面源文，请稍候再试';
  } else if (!payload.baseCommit || !payload.baseSha256) {
    custom.pagePath = pickerState.value.error || '请先选择有效的目标页面';
  }

  if (payload.quote !== undefined && baseBody.value) {
    if (countOccurrences(baseBody.value, payload.quote) === 0) {
      custom.quote = '所填原文未在当前页面源文中找到，请直接从上方源文预览框中划选填入';
    }
  }

  if (replacementIssues.value.length > 0) {
    custom.replacement = `修改后内容存在安全或排版问题：${replacementIssues.value[0]!.message}`;
  }

  return custom;
}

async function applyRateLimitCooldown(seconds?: number): Promise<void> {
  cooldownSeconds.value = 0;
  await nextTick();
  cooldownSeconds.value = seconds && seconds > 0 ? seconds : 30;
}

async function handleApiFailure(err: unknown): Promise<void> {
  if (err instanceof ApiError) {
    if (err.kind === 'rate_limited') {
      actionError.value = err.message;
      await applyRateLimitCooldown(err.retryAfterSeconds);
      return;
    }
    if (err.kind === 'unauthenticated') {
      loginRequiredBanner.value = true;
      return;
    }
    if (err.kind === 'validation') {
      return;
    }
    actionError.value = err.message;
    return;
  }
  actionError.value = err instanceof Error ? err.message : '操作未能完成，请稍后重试。';
}

async function handleSaveDraft(): Promise<void> {
  actionError.value = null;
  loginRequiredBanner.value = false;

  if (session.status.value === 'unknown' || session.status.value === 'loading') {
    await session.ensure();
  }
  if (session.status.value === 'anonymous') {
    loginRequiredBanner.value = true;
    session.openAuthModal();
    return;
  }

  try {
    await draft.saveRemote();
  } catch (err) {
    await handleApiFailure(err);
  }
}

async function handleSubmit(): Promise<void> {
  actionError.value = null;
  loginRequiredBanner.value = false;

  await checkReplacementMarkdown();

  const zodOk = draft.validate();
  const customErrors = checkQuickFixCustomRules();
  if (!confirmPrivacy.value) {
    customErrors.confirmPrivacy = '请勾选确认不包含个人隐私或内部系统链接';
  }
  if (!confirmLicense.value) {
    customErrors.confirmLicense = '请勾选同意内容以 CC BY-SA 4.0 协议发布';
  }
  if (Object.keys(customErrors).length > 0) {
    draft.setFieldErrors(customErrors);
  }

  if (!zodOk || Object.keys(customErrors).length > 0) {
    return;
  }

  if (session.status.value === 'unknown' || session.status.value === 'loading') {
    await session.ensure();
  }
  if (session.status.value === 'anonymous') {
    loginRequiredBanner.value = true;
    session.openAuthModal();
    return;
  }

  submitting.value = true;
  try {
    const result = await draft.submit({
      confirmPrivacy: confirmPrivacy.value,
      confirmLicense: confirmLicense.value,
    });
    submittedResult.value = result;
  } catch (err) {
    await handleApiFailure(err);
  } finally {
    submitting.value = false;
  }
}

function handleDiscard(): void {
  selectionFeedback.value = null;
  replacementIssues.value = [];
  confirmPrivacy.value = false;
  confirmLicense.value = false;
  actionError.value = null;
  draft.discard();
}

function startAnother(): void {
  submittedResult.value = null;
  handleDiscard();
}

onMounted(() => {
  if (apiAvailable) {
    void session.ensure();
  }
});
</script>

<template>
  <div class="scs-form-view">
    <template v-if="!apiAvailable">
      <FormTypeTabs current="quick_fix" />
      <div class="scs-form-view__disabled">
        <StateBlock state="disabled" />
      </div>
    </template>

    <template v-else-if="submittedResult">
      <FormTypeTabs current="quick_fix" />
      <section class="scs-card scs-submit-done" role="status">
        <div class="scs-submit-done__badge" aria-hidden="true">✓</div>
        <h2 class="scs-submit-done__title">快速纠错已提交审核</h2>
        <p class="scs-submit-done__desc">
          工单 <strong>{{ submittedResult.title }}</strong
          >（编号
          <span class="scs-mono">#{{ submittedResult.id.slice(0, 8) }}</span>
          ）已进入审核队列，感谢你帮助保持知识库准确！
        </p>
        <div class="scs-submit-done__actions">
          <a
            :href="
              withSiteBase(`/account/contribution?id=${encodeURIComponent(submittedResult.id)}`)
            "
            class="scs-btn scs-btn--primary"
          >
            查看审核进度
          </a>
          <button type="button" class="scs-btn scs-btn--secondary" @click="startAnother">
            继续提交其他纠错
          </button>
          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--secondary">
            返回共建中心
          </a>
        </div>
      </section>
    </template>

    <FormShell
      v-else
      type="quick_fix"
      title="快速纠错"
      subtitle="直接划选错别字、过期时间、失效链接或事实错误片段，30 秒内完成精准勘误"
      :save-state="draft.saveState.value"
      :busy="submitting || draft.loadingRemoteDraft.value"
      :errors="draft.errors.value"
      :restored="draft.restored.value"
      :auth-expired="draft.authExpired.value"
      :conflict="Boolean(draft.conflictError.value)"
      :cooldown="cooldownSeconds"
      :field-labels="FIELD_LABELS"
      :remote-detail="draft.remoteDetail.value"
      @save="handleSaveDraft"
      @submit="handleSubmit"
      @discard="handleDiscard"
      @reload-remote="draft.reloadRemote"
      @keep-local="draft.keepLocal"
    >
      <template #header>
        <FormTypeTabs current="quick_fix" :active-draft="draft.remoteDetail.value" />
      </template>

      <div
        v-if="
          (session.status.value === 'anonymous' || loginRequiredBanner) && !draft.authExpired.value
        "
        class="scs-anon-banner"
        role="status"
      >
        <span>登录后即可提交审核，当前填写的纠错内容会自动保存在本机。</span>
        <div class="scs-anon-banner__actions">
          <button type="button" class="scs-btn scs-btn--primary" @click="session.openAuthModal()">
            立即登录
          </button>
          <a :href="session.loginHref()" class="scs-btn scs-btn--secondary">独立登录页</a>
        </div>
      </div>

      <div v-if="actionError" class="scs-action-error" role="alert">
        {{ actionError }}
      </div>

      <PageSourcePicker
        :page-path="draft.value.value.pagePath"
        :anchor="anchorValue"
        :disabled="submitting"
        :page-error="draft.errors.value.pagePath"
        :anchor-error="draft.errors.value.anchor"
        @update:page-path="handlePagePathChange"
        @update:anchor="(val) => (anchorValue = val)"
        @loaded="handleSourceLoaded"
        @state-change="(st) => (pickerState = st)"
      />

      <!-- Issue Type Radio Cards -->
      <fieldset class="scs-fieldset" data-field="issue">
        <legend class="scs-fieldset__legend">
          <span>问题类型</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-radio-cards scs-radio-cards--5">
          <label
            v-for="opt in ISSUE_OPTIONS"
            :key="opt.value"
            class="scs-radio-card"
            :class="{ 'is-selected': draft.value.value.issue === opt.value }"
          >
            <input v-model="draft.value.value.issue" type="radio" name="issue" :value="opt.value" />
            <span class="scs-radio-card__label">{{ opt.label }}</span>
          </label>
        </div>
      </fieldset>

      <!-- Source Text Preview & Drag-Select Quote Picker -->
      <div v-if="baseBody && !pickerState.blocked" class="scs-quote-picker">
        <div class="scs-quote-picker__toolbar">
          <label :for="sourceBoxId" class="scs-quote-picker__title">
            从页面源文中划选摘录
            <span
              v-if="selectedSectionHeading && !showFullPageSource"
              class="scs-quote-picker__sub"
            >
              （当前小节：{{ selectedSectionHeading.text }}）
            </span>
          </label>
          <div class="scs-quote-picker__actions">
            <button
              v-if="selectedSectionHeading"
              type="button"
              class="scs-btn scs-btn--secondary scs-quote-picker__btn"
              @click="showFullPageSource = !showFullPageSource"
            >
              {{ showFullPageSource ? '仅显示所选小节' : '显示整页源文' }}
            </button>
            <button
              type="button"
              class="scs-btn scs-btn--primary scs-quote-picker__btn"
              @mousedown.prevent
              @click="fillQuoteFromSelection"
            >
              填入选中原文
            </button>
          </div>
        </div>

        <textarea
          :id="sourceBoxId"
          ref="sourcePreviewRef"
          :value="displayedSourceText"
          readonly
          rows="7"
          class="scs-textarea scs-quote-picker__source"
        />

        <p v-if="selectionFeedback" class="scs-quote-picker__feedback" role="status">
          {{ selectionFeedback }}
        </p>
      </div>

      <!-- Exact Untrimmed Quote -->
      <FieldRow
        id="quote"
        label="原文"
        :required="draft.value.value.replacement !== undefined"
        help="从上方源文框划选填入或原样粘贴（1–500 字，保留原始空格与符号，填写“改为”时必填）。"
        :error="draft.errors.value.quote"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-quote-field-wrap">
            <textarea
              :id="id"
              v-model="quoteValue"
              name="quote"
              class="scs-textarea scs-mono"
              rows="3"
              maxlength="500"
              placeholder="从上方源文框划选文字后点击“填入选中原文”，或在此粘贴需要修改的原句"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
            />
            <div v-if="quoteMatchStats" class="scs-quote-match" role="status">
              <span
                v-if="
                  (quoteMatchStats.scoped
                    ? quoteMatchStats.scopeCount
                    : quoteMatchStats.fullCount) === 1
                "
                class="scs-tag scs-tag--success"
              >
                ✓ 已精确匹配 1 处
              </span>
              <span
                v-else-if="
                  (quoteMatchStats.scoped
                    ? quoteMatchStats.scopeCount
                    : quoteMatchStats.fullCount) > 1
                "
                class="scs-tag scs-tag--warning scs-tabular"
              >
                匹配到
                {{
                  quoteMatchStats.scoped ? quoteMatchStats.scopeCount : quoteMatchStats.fullCount
                }}
                处，建议多选几个上下文字符以便唯一定位
              </span>
              <span
                v-else-if="quoteMatchStats.scoped && quoteMatchStats.fullCount > 0"
                class="scs-tag scs-tag--warning scs-tabular"
              >
                当前小节未出现，但在整页其他位置匹配到 {{ quoteMatchStats.fullCount }} 处
              </span>
              <span v-else class="scs-tag scs-tag--danger">
                未在当前源文中找到完全一致的片段，请尽量从上方源文框直接划选
              </span>
            </div>
          </div>
        </template>
      </FieldRow>

      <!-- Optional Replacement -->
      <FieldRow
        id="replacement"
        label="改为"
        :help="
          isEventPage
            ? '选填（0–500 字），不确定怎么改可以留空；活动页面替换文本内请勿包含裸露的 http(s):// 网址。'
            : '选填（0–500 字），填写建议替换后的准确文本；若不确定具体改法可留空，在下方说明即可。'
        "
        :error="draft.errors.value.replacement"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-replacement-wrap">
            <textarea
              :id="id"
              v-model="replacementValue"
              name="replacement"
              class="scs-textarea scs-mono"
              rows="3"
              maxlength="500"
              placeholder="选填：输入替换后的正确文本（与上方原文形成一对一替换）"
              :aria-describedby="describedBy"
              :aria-invalid="invalid || replacementIssues.length > 0 ? 'true' : 'false'"
              @blur="handleReplacementBlur"
            />
            <ul v-if="replacementIssues.length > 0" class="scs-inline-md-issues" role="list">
              <li
                v-for="(iss, idx) in replacementIssues"
                :key="`${iss.rule}-${idx}`"
                class="scs-inline-md-issues__item"
              >
                <span class="scs-mono">第 {{ iss.line }} 行</span>
                <span>{{ iss.message }}</span>
                <code v-if="iss.excerpt">{{ iss.excerpt }}</code>
              </li>
            </ul>
          </div>
        </template>
      </FieldRow>

      <!-- Required Comment -->
      <FieldRow
        id="comment"
        label="说明"
        required
        help="5–300 字，说明该处为什么有误或已过期，便于维护者快速核实。"
        :error="draft.errors.value.comment"
      >
        <template #default="{ id, describedBy, invalid }">
          <textarea
            :id="id"
            v-model="draft.value.value.comment"
            name="comment"
            class="scs-textarea"
            rows="3"
            minlength="5"
            maxlength="300"
            required
            placeholder="例如：图书馆 2026 秋季最新作息通知已将冬季闭馆时间调整为 22:30。"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('comment')"
            @blur="draft.validateField('comment')"
          />
        </template>
      </FieldRow>

      <!-- Optional Reference URL -->
      <FieldRow
        id="referenceUrl"
        label="参考或替换链接"
        help="选填（仅支持 https://），当反馈链接失效或依据新通知纠错时，请附上可用的新链接。"
        :error="draft.errors.value.referenceUrl"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="referenceUrlValue"
            name="referenceUrl"
            type="url"
            class="scs-input"
            placeholder="https://..."
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @blur="draft.validateField('referenceUrl')"
          />
        </template>
      </FieldRow>

      <div class="scs-form-divider" />

      <FieldRow
        id="note"
        label="给审核员的说明"
        help="可选（0–500 字），仅供维护者审核参考，不会公开展示。"
        :error="draft.errors.value.note"
      >
        <template #default="{ id, describedBy, invalid }">
          <textarea
            :id="id"
            v-model="noteValue"
            name="note"
            class="scs-textarea"
            rows="2"
            maxlength="500"
            placeholder="如有补充背景可在此备注（选填）"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
          />
        </template>
      </FieldRow>

      <fieldset class="scs-fieldset">
        <legend class="scs-fieldset__legend">
          <span>署名方式</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-radio-cards scs-radio-cards--2">
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.creditMode.value === 'public' }"
          >
            <input v-model="draft.creditMode.value" type="radio" name="creditMode" value="public" />
            <span class="scs-radio-card__label">公开署名（计入本页共建者与排行榜）</span>
          </label>
          <label
            class="scs-radio-card"
            :class="{ 'is-selected': draft.creditMode.value === 'anonymous' }"
          >
            <input
              v-model="draft.creditMode.value"
              type="radio"
              name="creditMode"
              value="anonymous"
            />
            <span class="scs-radio-card__label">匿名发布（公开页面与 Git 不展示昵称）</span>
          </label>
        </div>
        <p class="scs-field-row__help">署名写入公开的 Git 历史后无法撤回。</p>
      </fieldset>

      <div class="scs-check-group">
        <label class="scs-check-item" for="confirmLicense">
          <input
            id="confirmLicense"
            v-model="confirmLicense"
            name="confirmLicense"
            type="checkbox"
            :aria-invalid="draft.errors.value.confirmLicense ? 'true' : 'false'"
            @change="draft.clearFieldError('confirmLicense')"
          />
          <span>我同意内容以 CC BY-SA 4.0 发布</span>
        </label>
        <p v-if="draft.errors.value.confirmLicense" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.confirmLicense }}</span>
        </p>

        <label class="scs-check-item" for="confirmPrivacy">
          <input
            id="confirmPrivacy"
            v-model="confirmPrivacy"
            name="confirmPrivacy"
            type="checkbox"
            :aria-invalid="draft.errors.value.confirmPrivacy ? 'true' : 'false'"
            @change="draft.clearFieldError('confirmPrivacy')"
          />
          <span>内容不含姓名、学号、手机号、群号、内部系统链接等个人或内部信息</span>
        </label>
        <p v-if="draft.errors.value.confirmPrivacy" class="scs-field-row__error">
          <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
          <span>{{ draft.errors.value.confirmPrivacy }}</span>
        </p>
      </div>
    </FormShell>
  </div>
</template>

<style scoped>
.scs-form-view {
  min-width: 0;
}

.scs-form-view__disabled {
  margin-top: 16px;
}

.scs-anon-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-brand-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 13.5px;
}

.scs-anon-banner__actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-action-error {
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 13.5px;
  font-weight: 550;
}

.scs-fieldset {
  margin: 0 0 18px;
  padding: 0;
  border: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-fieldset__legend {
  padding: 0;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--scs-text-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.scs-radio-cards {
  display: grid;
  gap: 8px;
}

.scs-radio-cards--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.scs-radio-cards--5 {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.scs-radio-card {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 520;
  cursor: pointer;
}

.scs-radio-card:hover {
  border-color: var(--scs-brand);
}

.scs-radio-card.is-selected {
  border-color: var(--scs-brand);
  background: var(--scs-brand-soft);
  color: var(--scs-brand);
  font-weight: 600;
}

.scs-radio-card input[type='radio'] {
  flex: none;
  margin: 0;
  width: 15px;
  height: 15px;
}

.scs-quote-picker {
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-quote-picker__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-quote-picker__title {
  font-size: 13.5px;
  font-weight: 620;
  color: var(--scs-text-primary);
}

.scs-quote-picker__sub {
  font-weight: 500;
  color: var(--scs-text-subtle);
  font-size: 12.5px;
}

.scs-quote-picker__actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-quote-picker__btn {
  min-height: 32px;
  padding: 4px 12px;
  font-size: 12.5px;
}

.scs-quote-picker__source {
  font-family: var(--scs-font-mono);
  font-size: 12.5px;
  line-height: 1.6;
  background: var(--scs-bg-page);
}

.scs-quote-picker__feedback {
  margin: 0 !important;
  color: var(--scs-info-text) !important;
  font-size: 12.5px !important;
}

.scs-quote-field-wrap,
.scs-replacement-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-quote-match {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
}

.scs-inline-md-issues {
  list-style: none !important;
  margin: 0 !important;
  padding: 8px 10px !important;
  border: 1px solid var(--scs-danger-border);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
}

.scs-inline-md-issues__item {
  margin: 0 !important;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-form-divider {
  height: 1px;
  background: var(--scs-line);
  margin: 6px 0 18px;
}

.scs-check-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-check-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  line-height: 1.5;
  cursor: pointer;
}

.scs-check-item input[type='checkbox'] {
  flex: none;
  width: 17px;
  height: 17px;
  margin-top: 2px;
}

.scs-submit-done {
  margin-top: 18px;
  padding: 28px 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}

.scs-submit-done__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 9999px;
  background: var(--scs-success-bg);
  border: 1px solid var(--scs-success-border);
  color: var(--scs-success-text);
  font-size: 18px;
  font-weight: 700;
}

.scs-submit-done__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 20px !important;
  font-weight: 650 !important;
}

.scs-submit-done__desc {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 14px !important;
  line-height: 1.65 !important;
  max-width: 64ch;
}

.scs-submit-done__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
}

@media (max-width: 900px) {
  .scs-radio-cards--5 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .scs-radio-cards--2,
  .scs-radio-cards--5 {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-radio-card,
  .scs-quote-picker__btn {
    min-height: 44px;
  }

  .scs-quote-picker__source {
    font-size: max(16px, 1em);
  }
}
</style>
