<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { PayloadOf } from '@scswiki/shared/contracts/submissions';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import type { ExplainedMarkdownIssue } from '../../api/markdown-check';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import { useSubmissionDraft } from '../composables/useSubmissionDraft';
import FieldRow from '../ui/FieldRow.vue';
import FormShell from '../ui/FormShell.vue';
import FormTypeTabs from '../ui/FormTypeTabs.vue';
import MarkdownEditor from '../ui/MarkdownEditor.vue';
import PageSourcePicker, {
  normalizeIncomingPagePath,
  type PageSourceLoadedPayload,
  type PageSourcePickerState,
} from '../ui/PageSourcePicker.vue';
import StateBlock from '../ui/StateBlock.vue';

const SOURCE_REQUIRED_CATEGORIES = new Set(['start', 'services', 'campus', 'career', 'research']);

const CATEGORY_LABELS: Record<string, string> = {
  start: '新生专题',
  services: '办事指南',
  campus: '校园生活',
  career: '升学就业',
  research: '科研与实验室',
};

const FIELD_LABELS: Record<string, string> = {
  pagePath: '目标页面',
  anchor: '所在小节',
  proposedBody: '修订后页面正文',
  summary: '修改说明',
  reason: '修改依据',
  sourceUrls: '公开来源链接',
  note: '给审核员的说明',
  confirmPrivacy: '个人信息脱敏确认',
  confirmLicense: 'CC BY-SA 4.0 协议确认',
};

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

function createInitialPayload(): PayloadOf<'page_revision'> {
  const init = initialPathFromQuery();
  return {
    type: 'page_revision',
    pagePath: init.pagePath,
    anchor: init.anchor,
    baseCommit: '',
    baseSha256: '',
    proposedBody: '',
    summary: '',
    reason: '',
    sourceUrls: [],
    note: undefined,
  };
}

const contextKey = computed(() => {
  const { pagePath } = normalizeIncomingPagePath(query.values.value.path);
  return pagePath || 'new';
});

const draft = useSubmissionDraft({
  type: 'page_revision',
  contextKey,
  initial: createInitialPayload,
});

const editorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const baseBody = ref('');
const pageCategory = ref('');
const staleDraftBase = ref(false);
const pickerState = ref<PageSourcePickerState>({
  loading: false,
  ready: false,
  blocked: false,
  error: null,
});
const markdownIssues = ref<ExplainedMarkdownIssue[]>([]);
const sourceUrlRows = ref<string[]>(['']);
let lastLoadedPagePath = '';

const confirmPrivacy = ref(false);
const confirmLicense = ref(false);
const submitting = ref(false);
const cooldownSeconds = ref(0);
const actionError = ref<string | null>(null);
const loginRequiredBanner = ref(false);
const submittedResult = ref<SubmissionDetail | null>(null);

const isEventPage = computed(() => draft.value.value.pagePath.startsWith('/events/'));

const effectiveCategory = computed(() => {
  if (pageCategory.value) return pageCategory.value;
  return draft.value.value.pagePath.split('/').filter(Boolean)[0] ?? '';
});

const requiresSourceUrl = computed(() => SOURCE_REQUIRED_CATEGORIES.has(effectiveCategory.value));

const requiredCategoryLabel = computed(
  () => CATEGORY_LABELS[effectiveCategory.value] ?? effectiveCategory.value,
);

const anchorValue = computed<string>({
  get: () => draft.value.value.anchor ?? '',
  set: (val) => {
    const clean = val.trim();
    if (clean) draft.value.value.anchor = clean;
    else delete draft.value.value.anchor;
    draft.clearFieldError('anchor');
  },
});

const noteValue = computed<string>({
  get: () => draft.value.value.note ?? '',
  set: (val) => {
    draft.value.value.note = val ? val : undefined;
    draft.clearFieldError('note');
  },
});

function syncSourceRowsFromPayload(): void {
  const urls = draft.value.value.sourceUrls ?? [];
  sourceUrlRows.value = urls.length > 0 ? [...urls] : [''];
}

syncSourceRowsFromPayload();

watch(
  () => draft.remoteDetail.value,
  () => {
    syncSourceRowsFromPayload();
  },
);

watch(
  () => draft.restored.value,
  (isRestored) => {
    if (isRestored) syncSourceRowsFromPayload();
  },
);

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

function syncSourceUrlsToPayload(): void {
  draft.value.value.sourceUrls = sourceUrlRows.value.map((u) => u.trim()).filter(Boolean);
  draft.clearFieldError('sourceUrls');
}

function addSourceUrlRow(): void {
  if (sourceUrlRows.value.length < 5) {
    sourceUrlRows.value.push('');
  }
}

function removeSourceUrlRow(idx: number): void {
  if (sourceUrlRows.value.length <= 1) {
    sourceUrlRows.value = [''];
  } else {
    sourceUrlRows.value.splice(idx, 1);
  }
  syncSourceUrlsToPayload();
}

function handlePagePathChange(nextPath: string): void {
  const prevPath = draft.value.value.pagePath;
  draft.value.value.pagePath = nextPath;
  draft.clearFieldError('pagePath');
  if (nextPath !== prevPath) {
    staleDraftBase.value = false;
    markdownIssues.value = [];
  }
}

function handleSourceLoaded(info: PageSourceLoadedPayload): void {
  const switchedPage = lastLoadedPagePath !== '' && lastLoadedPagePath !== info.pagePath;
  const hadDraftForSamePage =
    !switchedPage &&
    draft.value.value.pagePath === info.pagePath &&
    draft.value.value.proposedBody.trim().length > 0;

  baseBody.value = info.baseBody;
  pageCategory.value = info.category;
  lastLoadedPagePath = info.pagePath;

  if (
    hadDraftForSamePage &&
    draft.value.value.baseSha256 &&
    draft.value.value.baseSha256 !== info.baseSha256
  ) {
    staleDraftBase.value = true;
  } else {
    staleDraftBase.value = false;
    draft.value.value.baseCommit = info.baseCommit;
    draft.value.value.baseSha256 = info.baseSha256;
  }

  if (!hadDraftForSamePage) {
    draft.value.value.baseCommit = info.baseCommit;
    draft.value.value.baseSha256 = info.baseSha256;
    draft.value.value.proposedBody = info.baseBody;
  }
}

function adoptLatestBaseBody(): void {
  staleDraftBase.value = false;
  draft.value.value.proposedBody = baseBody.value;
}

function checkReviseCustomRules(): Record<string, string> {
  const custom: Record<string, string> = {};
  const payload = draft.value.value;

  if (pickerState.value.blocked) {
    custom.pagePath = pickerState.value.error || '页面刚刚更新，请刷新后再试。';
  } else if (pickerState.value.loading) {
    custom.pagePath = '正在加载并核验页面源文，请稍候再提交';
  } else if (!payload.baseCommit || !payload.baseSha256) {
    custom.pagePath = pickerState.value.error || '请先选择有效的知识库目标页面';
  }

  if (
    baseBody.value &&
    payload.proposedBody.normalize('NFC').trim() === baseBody.value.normalize('NFC').trim()
  ) {
    custom.proposedBody = '提交的正文与当前页面源文完全一致，请先修改需要更正的内容';
  } else if (markdownIssues.value.length > 0) {
    custom.proposedBody = `修订正文存在 ${markdownIssues.value.length} 处安全或格式问题：${markdownIssues.value[0]!.message}`;
  }

  if (requiresSourceUrl.value && (payload.sourceUrls?.length ?? 0) === 0) {
    custom.sourceUrls = `“${requiredCategoryLabel.value}”栏目页面涉及事实与办事信息，至少需要提供 1 个公开来源链接（https://）`;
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
  syncSourceUrlsToPayload();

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
  syncSourceUrlsToPayload();

  if (editorRef.value) {
    markdownIssues.value = await editorRef.value.runCheck();
  }

  const zodOk = draft.validate();
  const customErrors = checkReviseCustomRules();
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
  sourceUrlRows.value = [''];
  markdownIssues.value = [];
  staleDraftBase.value = false;
  confirmPrivacy.value = false;
  confirmLicense.value = false;
  actionError.value = null;
  lastLoadedPagePath = '';
  draft.discard();
  if (baseBody.value) {
    draft.value.value.proposedBody = baseBody.value;
  }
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
      <FormTypeTabs current="page_revision" />
      <div class="scs-form-view__disabled">
        <StateBlock state="disabled" />
      </div>
    </template>

    <template v-else-if="submittedResult">
      <FormTypeTabs current="page_revision" />
      <section class="scs-card scs-submit-done" role="status">
        <div class="scs-submit-done__badge" aria-hidden="true">✓</div>
        <h2 class="scs-submit-done__title">词条修订建议已提交审核</h2>
        <p class="scs-submit-done__desc">
          工单 <strong>{{ submittedResult.title }}</strong
          >（编号
          <span class="scs-mono">#{{ submittedResult.id.slice(0, 8) }}</span>
          ）已进入审核队列。维护者将对照页面当前源文 Diff
          审阅，过审后秒级更新全站检索并同步创建仓库提交。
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
            继续修订其他词条
          </button>
          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--secondary">
            返回共建中心
          </a>
        </div>
      </section>
    </template>

    <FormShell
      v-else
      type="page_revision"
      title="修订现有词条"
      subtitle="基于目标页面的最新 Markdown 正文直接编辑补充，自动保留元数据并生成双栏对比"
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
        <FormTypeTabs current="page_revision" :active-draft="draft.remoteDetail.value" />
      </template>

      <div
        v-if="
          (session.status.value === 'anonymous' || loginRequiredBanner) && !draft.authExpired.value
        "
        class="scs-anon-banner"
        role="status"
      >
        <span>登录后即可提交审核，当前修订内容会自动保存在本机。</span>
        <div class="scs-anon-banner__actions">
          <button type="button" class="scs-btn scs-btn--primary" @click="session.openAuthModal()">
            立即登录
          </button>
          <a :href="session.loginHref()" class="scs-btn scs-btn--secondary">独立登录页</a>
        </div>
      </div>

      <div v-if="staleDraftBase" class="scs-stale-banner" role="alert">
        <span
          >线上原页面在你保存草稿后已有更新。你可以切换至“修改对比”核对差异，或重置为线上最新正文：</span
        >
        <button type="button" class="scs-btn scs-btn--secondary" @click="adoptLatestBaseBody">
          重置为最新线上源文
        </button>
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
        :show-front-matter="true"
        @update:page-path="handlePagePathChange"
        @update:anchor="(val) => (anchorValue = val)"
        @loaded="handleSourceLoaded"
        @state-change="(st) => (pickerState = st)"
      />

      <FieldRow
        id="proposedBody"
        label="页面正文"
        required
        :help="
          isEventPage
            ? '只修改需要更正的部分；活动页面正文中请勿新增裸露的 http(s):// 或 www. 网址。可切换到“修改对比”查看变更行。'
            : '只修改需要更正的部分，保留原有的必要组件标记；可切换“预览”或“修改对比”检查排版。'
        "
        :error="draft.errors.value.proposedBody"
      >
        <template #default="{ id, describedBy, invalid }">
          <MarkdownEditor
            :id="id"
            ref="editorRef"
            v-model="draft.value.value.proposedBody"
            name="proposedBody"
            :baseline="baseBody"
            :show-diff="true"
            :event-page="isEventPage"
            :min-length="20"
            :max-length="100000"
            :rows="14"
            :disabled="!draft.value.value.pagePath || pickerState.loading || pickerState.blocked"
            :described-by="describedBy"
            :invalid="invalid"
            diff-label="页面正文修订前后对比"
            placeholder="请先在上方选择要修订的目标页面，系统将自动载入页面原始 Markdown 正文…"
            @update:model-value="draft.clearFieldError('proposedBody')"
            @issues-change="(found) => (markdownIssues = found)"
            @blur="draft.validateField('proposedBody')"
          />
        </template>
      </FieldRow>

      <FieldRow
        id="summary"
        label="修改说明"
        required
        help="5–80 字，简要概括本次修改内容（将作为审核工单与提交记录标题，例如：更新 2026 年转专业考核细则）。"
        :error="draft.errors.value.summary"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="draft.value.value.summary"
            name="summary"
            type="text"
            class="scs-input"
            minlength="5"
            maxlength="80"
            required
            placeholder="例如：更新 2026 年计算机学院转专业笔试与面试比重说明"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('summary')"
            @blur="draft.validateField('summary')"
          />
        </template>
      </FieldRow>

      <FieldRow
        id="reason"
        label="修改依据"
        required
        help="5–500 字，说明原内容哪里过时或有缺漏，以及本次修订所依据的事实或亲身核实情况。"
        :error="draft.errors.value.reason"
      >
        <template #default="{ id, describedBy, invalid }">
          <textarea
            :id="id"
            v-model="draft.value.value.reason"
            name="reason"
            class="scs-textarea"
            rows="3"
            minlength="5"
            maxlength="500"
            required
            placeholder="例如：依据教务处与计算机学院最新发布的转专业工作方案核对更新。"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('reason')"
            @blur="draft.validateField('reason')"
          />
        </template>
      </FieldRow>

      <FieldRow
        id="sourceUrls"
        label="公开来源"
        :required="requiresSourceUrl"
        :help="
          requiresSourceUrl
            ? `当前页面属于“${requiredCategoryLabel}”栏目，必须至少提供 1 条 https:// 公开通知或权威参考链接（最多 5 条）。`
            : '可选（0–5 条 https:// 链接），附上学校官网通知或权威文档地址可大幅加快审核通过速度。'
        "
        :error="draft.errors.value.sourceUrls"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-list-editor">
            <div
              v-for="(_, idx) in sourceUrlRows"
              :key="`rev-src-${idx}`"
              class="scs-list-editor__row"
            >
              <input
                :id="idx === 0 ? id : `sourceUrls-${idx}`"
                v-model="sourceUrlRows[idx]"
                :name="`sourceUrls.${idx}`"
                :aria-label="`公开来源链接第 ${idx + 1} 条`"
                type="url"
                class="scs-input"
                placeholder="https://..."
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                :aria-describedby="idx === 0 ? describedBy : undefined"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="syncSourceUrlsToPayload"
                @blur="syncSourceUrlsToPayload"
              />
              <button
                v-if="sourceUrlRows.length > 1"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="removeSourceUrlRow(idx)"
              >
                移除
              </button>
            </div>
            <div>
              <button
                v-if="sourceUrlRows.length < 5"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="addSourceUrlRow"
              >
                + 添加公开来源链接
              </button>
            </div>
          </div>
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
            placeholder="如有补充说明可在此留言（选填）"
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

.scs-stale-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text);
  font-size: 13.5px;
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

.scs-list-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-list-editor__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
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
  gap: 10px;
}

.scs-radio-cards--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.scs-radio-card {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 12px;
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
  width: 16px;
  height: 16px;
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

@media (max-width: 760px) {
  .scs-radio-cards--2 {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-radio-card {
    min-height: 44px;
  }
}
</style>
