<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import type { PayloadOf } from '@scswiki/shared/contracts/submissions';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { quickCodeOf } from '@scswiki/shared/quick-codes';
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
import { splitFrontMatterAndBody } from '../ui/PageSourcePicker.vue';
import StateBlock from '../ui/StateBlock.vue';

type FaqTarget = '/start/faq' | '/faq/community';
type GuideSection = 'study' | 'development' | 'competitions' | 'career' | 'campus' | 'research';
type SourceRow = { name: string; url: string };

const GUIDE_SECTIONS: ReadonlyArray<{ value: GuideSection; label: string }> = [
  { value: 'study', label: '专业学习（/study/）' },
  { value: 'development', label: '开发与工具（/development/）' },
  { value: 'competitions', label: '学科竞赛（/competitions/）' },
  { value: 'career', label: '升学就业（/career/）' },
  { value: 'campus', label: '校园生活（/campus/）' },
  { value: 'research', label: '科研与项目（/research/）' },
];

const HIGH_RISK_GUIDE_SECTIONS = new Set<GuideSection>(['campus', 'career', 'research']);
const AUDIENCE_PRESETS = ['本科新生', '全体本科生', '考研同学', '竞赛入门'] as const;

const FIELD_LABELS: Record<string, string> = {
  kind: '内容类型',
  target: '收录页面',
  question: '问题标题',
  answer: '回答正文',
  section: '所属栏目',
  slug: '页面地址标识',
  title: '指南标题',
  description: '内容摘要',
  audience: '适用对象',
  body: '指南正文',
  sourceType: '内容性质',
  sources: '公开来源',
  note: '给审核员的说明',
  confirmPrivacy: '个人信息脱敏确认',
  confirmLicense: 'CC BY-SA 4.0 协议确认',
};

const session = useSession();
const query = useQueryParams(['target', 'draft'] as const);

function resolveInitialTarget(): FaqTarget {
  const raw = query.values.value.target.trim();
  return raw === '/start/faq' || raw === '/faq/community' ? raw : '/faq/community';
}

function createInitialPayload(): PayloadOf<'faq_guide'> {
  return {
    type: 'faq_guide',
    kind: 'faq',
    target: resolveInitialTarget(),
    question: '',
    answer: '',
    sourceType: 'experience',
    sources: [],
    note: undefined,
  };
}

const contextKey = computed(() => {
  const raw = query.values.value.target.trim();
  if (raw === '/start/faq' || raw === '/faq/community') return raw;
  return 'new';
});

const draft = useSubmissionDraft({
  type: 'faq_guide',
  contextKey,
  initial: createInitialPayload,
});

const faqBranch = reactive<{
  target: FaqTarget;
  question: string;
  answer: string;
}>({
  target: resolveInitialTarget(),
  question: '',
  answer: '',
});

const guideBranch = reactive<{
  section: GuideSection;
  slug: string;
  title: string;
  description: string;
  audience: string[];
  body: string;
}>({
  section: 'study',
  slug: '',
  title: '',
  description: '',
  audience: ['本科生'],
  body: '',
});

const activeKind = ref<'faq' | 'guide'>('faq');
const sourceType = ref<'experience' | 'official'>('experience');
const sourceRows = ref<SourceRow[]>([{ name: '', url: '' }]);
const noteText = ref('');
const audienceDraft = ref('');
const slugTouched = ref(false);

const faqEditorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const guideEditorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const faqIssues = ref<ExplainedMarkdownIssue[]>([]);
const guideIssues = ref<ExplainedMarkdownIssue[]>([]);

const existingFaqHeadings = reactive<Record<FaqTarget, Set<string>>>({
  '/start/faq': new Set(),
  '/faq/community': new Set(),
});
const manifestPages = ref<Set<string>>(new Set());

const confirmPrivacy = ref(false);
const confirmLicense = ref(false);
const submitting = ref(false);
const cooldownSeconds = ref(0);
const actionError = ref<string | null>(null);
const loginRequiredBanner = ref(false);
const submittedResult = ref<SubmissionDetail | null>(null);
let syncingFromDraft = false;

function buildValidSources(): Array<{ name: string; url: string }> {
  return sourceRows.value
    .map((row) => ({ name: row.name.trim(), url: row.url.trim() }))
    .filter((row) => row.name.length > 0 || row.url.length > 0);
}

function buildStrictPayload(): PayloadOf<'faq_guide'> {
  const cleanSources = buildValidSources();
  const cleanNote = noteText.value.trim() ? noteText.value : undefined;

  if (activeKind.value === 'guide') {
    return {
      type: 'faq_guide',
      kind: 'guide',
      section: guideBranch.section,
      slug: guideBranch.slug,
      title: guideBranch.title,
      description: guideBranch.description,
      audience: [...guideBranch.audience],
      body: guideBranch.body,
      sourceType: sourceType.value,
      sources: cleanSources,
      ...(cleanNote !== undefined ? { note: cleanNote } : {}),
    };
  }

  return {
    type: 'faq_guide',
    kind: 'faq',
    target: faqBranch.target,
    question: faqBranch.question,
    answer: faqBranch.answer,
    sourceType: sourceType.value,
    sources: cleanSources,
    ...(cleanNote !== undefined ? { note: cleanNote } : {}),
  };
}

function pushBranchesToDraft(): void {
  if (syncingFromDraft) return;
  draft.value.value = buildStrictPayload();
}

function hydrateBranchesFromPayload(raw: Record<string, unknown>): void {
  syncingFromDraft = true;
  try {
    activeKind.value = raw.kind === 'guide' ? 'guide' : 'faq';
    sourceType.value = raw.sourceType === 'official' ? 'official' : 'experience';
    noteText.value = typeof raw.note === 'string' ? raw.note : '';

    if (Array.isArray(raw.sources) && raw.sources.length > 0) {
      sourceRows.value = raw.sources.map((s) => {
        const obj = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
        return {
          name: typeof obj.name === 'string' ? obj.name : '',
          url: typeof obj.url === 'string' ? obj.url : '',
        };
      });
    } else {
      sourceRows.value = [{ name: '', url: '' }];
    }

    if (raw.target === '/start/faq' || raw.target === '/faq/community') {
      faqBranch.target = raw.target;
    }
    if (typeof raw.question === 'string') faqBranch.question = raw.question;
    if (typeof raw.answer === 'string') faqBranch.answer = raw.answer;

    if (
      typeof raw.section === 'string' &&
      GUIDE_SECTIONS.some((sec) => sec.value === raw.section)
    ) {
      guideBranch.section = raw.section as GuideSection;
    }
    if (typeof raw.slug === 'string') {
      guideBranch.slug = raw.slug;
      if (raw.slug) slugTouched.value = true;
    }
    if (typeof raw.title === 'string') guideBranch.title = raw.title;
    if (typeof raw.description === 'string') guideBranch.description = raw.description;
    if (Array.isArray(raw.audience)) {
      guideBranch.audience = raw.audience.filter((a): a is string => typeof a === 'string');
    }
    if (typeof raw.body === 'string') guideBranch.body = raw.body;
  } finally {
    syncingFromDraft = false;
  }

  // Re-assign strictly shaped union branch so no stray keys from the other branch remain.
  draft.value.value = buildStrictPayload();
}

hydrateBranchesFromPayload(draft.value.value as unknown as Record<string, unknown>);

watch(
  () => draft.remoteDetail.value,
  (detail) => {
    if (detail?.payload) {
      hydrateBranchesFromPayload(detail.payload as Record<string, unknown>);
    }
  },
);

watch(
  () => draft.restored.value,
  (restored) => {
    if (restored) {
      hydrateBranchesFromPayload(draft.value.value as unknown as Record<string, unknown>);
    }
  },
);

watch(
  [activeKind, sourceType, noteText, faqBranch, guideBranch, sourceRows],
  () => {
    pushBranchesToDraft();
  },
  { deep: true },
);

watch(
  () => query.values.value.target,
  (nextTarget) => {
    const clean = nextTarget.trim();
    if (!query.values.value.draft && (clean === '/start/faq' || clean === '/faq/community')) {
      activeKind.value = 'faq';
      faqBranch.target = clean;
    }
  },
);

const showHighRiskExperienceReminder = computed(
  () =>
    activeKind.value === 'guide' &&
    HIGH_RISK_GUIDE_SECTIONS.has(guideBranch.section) &&
    sourceType.value === 'experience' &&
    buildValidSources().length === 0,
);

function switchKind(nextKind: 'faq' | 'guide'): void {
  if (activeKind.value === nextKind) return;
  activeKind.value = nextKind;
  pushBranchesToDraft();
}

function handleGuideTitleInput(): void {
  draft.clearFieldError('title');
  if (!slugTouched.value) {
    const candidate = guideBranch.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    if (candidate.length >= 2) {
      guideBranch.slug = candidate;
    }
  }
}

function commitAudience(rawVal?: string): void {
  const clean = (rawVal ?? audienceDraft.value).normalize('NFC').trim();
  if (!clean) return;
  if (guideBranch.audience.length >= 3) {
    draft.setFieldErrors({ audience: '适用对象最多添加 3 个标签' });
    return;
  }
  if (clean.length > 20 || /[<>{}`]/.test(clean)) {
    draft.setFieldErrors({ audience: '单个适用对象需在 1–20 字以内且不含特殊标记字符' });
    return;
  }
  if (!guideBranch.audience.includes(clean)) {
    guideBranch.audience = [...guideBranch.audience, clean];
  }
  if (rawVal === undefined) {
    audienceDraft.value = '';
  }
  draft.clearFieldError('audience');
}

function handleAudienceKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    commitAudience();
  }
}

function removeAudience(idx: number): void {
  guideBranch.audience = guideBranch.audience.filter((_, i) => i !== idx);
}

function addSourceRow(): void {
  if (sourceRows.value.length < 8) {
    sourceRows.value.push({ name: '', url: '' });
  }
}

function removeSourceRow(idx: number): void {
  if (sourceRows.value.length <= 1) {
    sourceRows.value = [{ name: '', url: '' }];
  } else {
    sourceRows.value.splice(idx, 1);
  }
  draft.clearFieldError('sources');
}

function normalizeQuestionText(raw: string): string {
  return raw
    .normalize('NFC')
    .trim()
    .replace(/^\d+\.\s*/, '')
    .replace(/[？?。！!，,、；;：:…~～.]+$/u, '')
    .trim();
}

async function loadTargetFaqHeadings(target: FaqTarget): Promise<void> {
  if (typeof window === 'undefined' || existingFaqHeadings[target].size > 0) return;
  const rel = target === '/start/faq' ? 'start/faq.md' : 'faq/community.md';
  try {
    const res = await fetch(withSiteBase(`/page-source/${rel}`));
    if (!res.ok) return;
    const raw = await res.text();
    const { body } = splitFrontMatterAndBody(raw);
    const set = new Set<string>();
    for (const line of body.split('\n')) {
      const m = /^##\s+(.+)$/.exec(line.trim());
      if (m?.[1]) {
        const cleaned = normalizeQuestionText(m[1].replace(/\{#[^\s{}]+\}\s*$/, ''));
        if (cleaned) set.add(cleaned);
      }
    }
    existingFaqHeadings[target] = set;
  } catch {
    // Non-fatal in test/offline environments.
  }
}

async function loadManifestPages(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const res = await fetch(withSiteBase('/page-source/manifest.json'));
    if (!res.ok) return;
    const data = (await res.json()) as { pages?: Record<string, unknown> };
    if (data.pages) {
      manifestPages.value = new Set(Object.keys(data.pages));
    }
  } catch {
    // Non-fatal.
  }
}

watch(
  () => faqBranch.target,
  (nextTarget) => {
    void loadTargetFaqHeadings(nextTarget);
  },
);

function checkFaqGuideCustomRules(): Record<string, string> {
  const custom: Record<string, string> = {};

  if (activeKind.value === 'faq') {
    const q = faqBranch.question.normalize('NFC').trim();
    if (q && /[？?。！!，,、；;：:…~～.]$/u.test(q)) {
      custom.question = '问题末尾请勿添加问号等标点符号（系统发布时会自动加上“？”）';
    } else if (q && existingFaqHeadings[faqBranch.target].has(normalizeQuestionText(q))) {
      custom.question = '所选页面中已存在相同的问题，请改用“修订现有词条”补充该回答';
    }

    if (faqIssues.value.length > 0) {
      custom.answer = `回答内容存在 ${faqIssues.value.length} 处格式或安全问题：${faqIssues.value[0]!.message}`;
    }
  } else {
    const cleanSlug = guideBranch.slug.trim();
    if (cleanSlug) {
      const section = guideBranch.section;
      const docRel = `${section}/${cleanSlug}.md`;
      const dirRel = `${section}/${cleanSlug}/index.md`;
      if (
        cleanSlug === 'index' ||
        manifestPages.value.has(docRel) ||
        manifestPages.value.has(dirRel) ||
        quickCodeOf(`/${section}/${cleanSlug}`) !== null ||
        quickCodeOf(`/${section}/${cleanSlug}/`) !== null
      ) {
        custom.slug = '该栏目下已存在同名的页面地址或保留路径，请更换英文短横线标识';
      }
    }

    if (guideIssues.value.length > 0) {
      custom.body = `指南正文存在 ${guideIssues.value.length} 处格式或安全问题：${guideIssues.value[0]!.message}`;
    }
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
  actionError.value = err instanceof Error ? err.message : '操作未能完成，请稍后再试。';
}

async function handleSaveDraft(): Promise<void> {
  actionError.value = null;
  loginRequiredBanner.value = false;
  if (activeKind.value === 'guide' && audienceDraft.value.trim()) {
    commitAudience();
  }
  pushBranchesToDraft();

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
  if (activeKind.value === 'guide' && audienceDraft.value.trim()) {
    commitAudience();
  }
  pushBranchesToDraft();

  if (activeKind.value === 'faq' && faqEditorRef.value) {
    faqIssues.value = await faqEditorRef.value.runCheck();
  } else if (activeKind.value === 'guide' && guideEditorRef.value) {
    guideIssues.value = await guideEditorRef.value.runCheck();
  }

  const zodOk = draft.validate();
  const customErrors = checkFaqGuideCustomRules();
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
  faqBranch.target = resolveInitialTarget();
  faqBranch.question = '';
  faqBranch.answer = '';
  guideBranch.section = 'study';
  guideBranch.slug = '';
  guideBranch.title = '';
  guideBranch.description = '';
  guideBranch.audience = ['本科生'];
  guideBranch.body = '';
  activeKind.value = 'faq';
  sourceType.value = 'experience';
  sourceRows.value = [{ name: '', url: '' }];
  noteText.value = '';
  audienceDraft.value = '';
  slugTouched.value = false;
  faqIssues.value = [];
  guideIssues.value = [];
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
  void loadTargetFaqHeadings(faqBranch.target);
  void loadManifestPages();
});
</script>

<template>
  <div class="scs-form-view">
    <template v-if="!apiAvailable">
      <FormTypeTabs current="faq_guide" />
      <div class="scs-form-view__disabled">
        <StateBlock state="disabled" />
      </div>
    </template>

    <template v-else-if="submittedResult">
      <FormTypeTabs current="faq_guide" />
      <section class="scs-card scs-submit-done" role="status">
        <div class="scs-submit-done__badge" aria-hidden="true">✓</div>
        <h2 class="scs-submit-done__title">
          {{ activeKind === 'guide' ? '专题指南已提交审核' : '问答内容已提交审核' }}
        </h2>
        <p class="scs-submit-done__desc">
          工单 <strong>{{ submittedResult.title }}</strong
          >（编号
          <span class="scs-mono">#{{ submittedResult.id.slice(0, 8) }}</span>
          ）已进入维护者审核队列，过审后将秒级更新智能助手检索并自动发布至对应栏目。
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
            继续撰写新内容
          </button>
          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--secondary">
            返回共建中心
          </a>
        </div>
      </section>
    </template>

    <FormShell
      v-else
      type="faq_guide"
      :title="activeKind === 'guide' ? '新建专题经验指南' : '补充常见问答（FAQ）'"
      :subtitle="
        activeKind === 'guide'
          ? '创建一篇结构完整的学习路线、工具开发或校园生活专题指南（优质深度指南最高可评定 +100 贡献值）'
          : '追加一条高频问答至“新生常见问题”或“同学问答”页面（+15 ~ +30 贡献值）'
      "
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
        <FormTypeTabs current="faq_guide" :active-draft="draft.remoteDetail.value" />
      </template>

      <div
        v-if="
          (session.status.value === 'anonymous' || loginRequiredBanner) && !draft.authExpired.value
        "
        class="scs-anon-banner"
        role="status"
      >
        <span>登录后即可提交审核，当前撰写的内容会自动保存在本机。</span>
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

      <!-- Top Kind Switch: FAQ vs Guide -->
      <fieldset class="scs-fieldset" data-field="kind">
        <legend class="scs-fieldset__legend">
          <span>内容类型</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-radio-cards scs-radio-cards--2">
          <label
            class="scs-radio-card scs-radio-card--stack"
            :class="{ 'is-selected': activeKind === 'faq' }"
          >
            <div class="scs-radio-card__top">
              <input
                type="radio"
                name="kind"
                value="faq"
                :checked="activeKind === 'faq'"
                @change="switchKind('faq')"
              />
              <span class="scs-radio-card__label">补充问答（FAQ）</span>
            </div>
            <span class="scs-radio-card__desc">针对单一具体问题的简明解答（+15 ~ +30 贡献值）</span>
          </label>

          <label
            class="scs-radio-card scs-radio-card--stack"
            :class="{ 'is-selected': activeKind === 'guide' }"
          >
            <div class="scs-radio-card__top">
              <input
                type="radio"
                name="kind"
                value="guide"
                :checked="activeKind === 'guide'"
                @change="switchKind('guide')"
              />
              <span class="scs-radio-card__label">新建专题指南</span>
            </div>
            <span class="scs-radio-card__desc">创建独立导学页面，体系完整最高评定 +100 贡献值</span>
          </label>
        </div>
      </fieldset>

      <!-- Mode A: FAQ -->
      <template v-if="activeKind === 'faq'">
        <FieldRow
          id="target"
          label="收录到"
          required
          help="选择问答归属页面：入学报到相关选“新生常见问题”，日常学习与校园问答选“同学问答”。"
          :error="draft.errors.value.target"
        >
          <template #default="{ id, describedBy, invalid }">
            <select
              :id="id"
              v-model="faqBranch.target"
              name="target"
              class="scs-select"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
            >
              <option value="/faq/community">同学问答（/faq/community）</option>
              <option value="/start/faq">新生常见问题（/start/faq）</option>
            </select>
          </template>
        </FieldRow>

        <FieldRow
          id="question"
          label="问题"
          required
          help="4–40 字，末尾请勿带问号等标点（系统发布时会自动加上“？”）。"
          :error="draft.errors.value.question"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="faqBranch.question"
              name="question"
              type="text"
              class="scs-input"
              minlength="4"
              maxlength="40"
              required
              placeholder="例如：行署校区宿舍晚上几点断电或断网"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="draft.clearFieldError('question')"
              @blur="
                draft.validateField('question');
                draft.setFieldErrors(
                  checkFaqGuideCustomRules().question
                    ? { question: checkFaqGuideCustomRules().question! }
                    : {},
                );
              "
            />
          </template>
        </FieldRow>

        <FieldRow
          id="answer"
          label="回答"
          required
          help="10–3000 字 Markdown；由于问题本身将生成二级标题（##），回答内如需分节请仅使用 ### 三级小标题。"
          :error="draft.errors.value.answer"
        >
          <template #default="{ id, describedBy, invalid }">
            <MarkdownEditor
              :id="id"
              ref="faqEditorRef"
              v-model="faqBranch.answer"
              name="answer"
              allowed-headings="h3-only"
              :min-length="10"
              :max-length="3000"
              :rows="8"
              :described-by="describedBy"
              :invalid="invalid"
              placeholder="请写明结论、适用范围与注意事项……"
              @update:model-value="draft.clearFieldError('answer')"
              @issues-change="(found) => (faqIssues = found)"
              @blur="draft.validateField('answer')"
            />
          </template>
        </FieldRow>
      </template>

      <!-- Mode B: Guide -->
      <template v-else>
        <div class="scs-row-2col">
          <FieldRow
            id="section"
            label="所属栏目"
            required
            help="政策与办事指南类内容请改用“修订现有词条”。"
            :error="draft.errors.value.section"
          >
            <template #default="{ id, describedBy, invalid }">
              <select
                :id="id"
                v-model="guideBranch.section"
                name="section"
                class="scs-select"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
              >
                <option v-for="sec in GUIDE_SECTIONS" :key="sec.value" :value="sec.value">
                  {{ sec.label }}
                </option>
              </select>
            </template>
          </FieldRow>

          <FieldRow
            id="slug"
            label="页面地址"
            required
            help="英文小写字母、数字与短横线（2–48 字符，如 compiler-study-guide）。"
            :error="draft.errors.value.slug"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="guideBranch.slug"
                name="slug"
                type="text"
                class="scs-input scs-mono"
                minlength="2"
                maxlength="48"
                pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
                required
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                placeholder="例如：linux-env-setup"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="
                  slugTouched = true;
                  draft.clearFieldError('slug');
                "
                @blur="
                  draft.validateField('slug');
                  draft.setFieldErrors(
                    checkFaqGuideCustomRules().slug
                      ? { slug: checkFaqGuideCustomRules().slug! }
                      : {},
                  );
                "
              />
            </template>
          </FieldRow>
        </div>

        <FieldRow
          id="title"
          label="标题"
          required
          help="4–40 字，作为新页面的主标题与侧栏导航名称。"
          :error="draft.errors.value.title"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="guideBranch.title"
              name="title"
              type="text"
              class="scs-input"
              minlength="4"
              maxlength="40"
              required
              placeholder="例如：计算机专业本科生 Linux 开发环境配置入门"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="handleGuideTitleInput"
              @blur="draft.validateField('title')"
            />
          </template>
        </FieldRow>

        <FieldRow
          id="description"
          label="摘要"
          required
          help="10–80 字，概述本篇指南解决的核心问题与阅读收获。"
          :error="draft.errors.value.description"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="guideBranch.description"
              name="description"
              type="text"
              class="scs-input"
              minlength="10"
              maxlength="80"
              required
              placeholder="例如：面向低年级同学整理 WSL2、SSH 密钥配置与常用命令行工具上手路径。"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="draft.clearFieldError('description')"
              @blur="draft.validateField('description')"
            />
          </template>
        </FieldRow>

        <FieldRow
          id="audience"
          label="适用对象"
          required
          help="1–3 个读者群体标签（每项 1–20 字），可点击快捷标签或自行输入添加。"
          :error="draft.errors.value.audience"
        >
          <template #default="{ id, describedBy, invalid }">
            <div class="scs-tag-input-box">
              <div class="scs-tag-input-row">
                <input
                  :id="id"
                  v-model="audienceDraft"
                  name="audience"
                  type="text"
                  class="scs-input"
                  maxlength="20"
                  placeholder="输入适用对象，如：大一新生"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : 'false'"
                  @keydown="handleAudienceKeydown"
                  @blur="commitAudience()"
                />
                <button type="button" class="scs-btn scs-btn--secondary" @click="commitAudience()">
                  添加
                </button>
              </div>
              <div class="scs-preset-row">
                <span class="scs-preset-row__label">常用：</span>
                <button
                  v-for="preset in AUDIENCE_PRESETS"
                  :key="preset"
                  type="button"
                  class="scs-preset-btn"
                  :disabled="
                    guideBranch.audience.includes(preset) || guideBranch.audience.length >= 3
                  "
                  @click="commitAudience(preset)"
                >
                  + {{ preset }}
                </button>
              </div>
              <div v-if="guideBranch.audience.length > 0" class="scs-chip-list">
                <span
                  v-for="(aud, idx) in guideBranch.audience"
                  :key="`${aud}-${idx}`"
                  class="scs-tag scs-tag--brand scs-chip"
                >
                  <span>{{ aud }}</span>
                  <button
                    type="button"
                    class="scs-chip__remove"
                    :aria-label="`移除适用对象 ${aud}`"
                    @click="removeAudience(idx)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </div>
          </template>
        </FieldRow>

        <div v-if="showHighRiskExperienceReminder" class="scs-gentle-warning" role="status">
          提示：你选择了事实核验要求较高的栏目（校园生活 / 升学就业 /
          科研与项目），且当前为“经验分享”未附公开来源。建议尽量补充相关学校通知链接；若纯属学长学姐个人经验，审核员可能会将其标记为“待核验”提示读者参考。
        </div>

        <FieldRow
          id="body"
          label="正文"
          required
          help="200–20000 字 Markdown，请使用 ## 二级与 ### 三级标题组织章节（页面主标题 # 由系统根据上方“标题”自动生成）。"
          :error="draft.errors.value.body"
        >
          <template #default="{ id, describedBy, invalid }">
            <MarkdownEditor
              :id="id"
              ref="guideEditorRef"
              v-model="guideBranch.body"
              name="body"
              allowed-headings="h2-h3"
              :min-length="200"
              :max-length="20000"
              :rows="14"
              :described-by="describedBy"
              :invalid="invalid"
              placeholder="## 适用场景与准备清单&#10;&#10;正文内容……&#10;&#10;## 核心步骤与常见问题&#10;&#10;正文内容……"
              @update:model-value="draft.clearFieldError('body')"
              @issues-change="(found) => (guideIssues = found)"
              @blur="draft.validateField('body')"
            />
          </template>
        </FieldRow>
      </template>

      <!-- Common Source Fields (sourceType + sources) -->
      <fieldset class="scs-fieldset" data-field="sourceType">
        <legend class="scs-fieldset__legend">
          <span>内容性质</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-radio-cards scs-radio-cards--2">
          <label class="scs-radio-card" :class="{ 'is-selected': sourceType === 'experience' }">
            <input v-model="sourceType" type="radio" name="sourceType" value="experience" />
            <span class="scs-radio-card__label">经验分享（学长学姐实践总结）</span>
          </label>
          <label class="scs-radio-card" :class="{ 'is-selected': sourceType === 'official' }">
            <input v-model="sourceType" type="radio" name="sourceType" value="official" />
            <span class="scs-radio-card__label">依据官方来源（必须附公开链接）</span>
          </label>
        </div>
      </fieldset>

      <FieldRow
        id="sources"
        label="公开来源"
        :required="sourceType === 'official'"
        :help="
          sourceType === 'official'
            ? '依据官方来源时至少需填写 1 项来源名称与 https:// 链接（最多 8 项）。'
            : '选填（0–8 项），附上参考文档或学校通知链接有助于提升词条可信度。'
        "
        :error="draft.errors.value.sources"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-sources-editor">
            <div
              v-for="(row, idx) in sourceRows"
              :key="`faq-src-${idx}`"
              class="scs-sources-editor__row"
            >
              <input
                :id="idx === 0 ? id : `sources-name-${idx}`"
                v-model="row.name"
                :name="`sources.${idx}.name`"
                :aria-label="`来源第 ${idx + 1} 项名称`"
                type="text"
                class="scs-input"
                maxlength="80"
                placeholder="来源名称（如：教务处 2026 选课通知）"
                :aria-describedby="idx === 0 ? describedBy : undefined"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('sources')"
              />
              <input
                v-model="row.url"
                :name="`sources.${idx}.url`"
                :aria-label="`来源第 ${idx + 1} 项 https 链接`"
                type="url"
                class="scs-input"
                placeholder="https://..."
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('sources')"
              />
              <button
                v-if="sourceRows.length > 1 || row.name || row.url"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="removeSourceRow(idx)"
              >
                移除
              </button>
            </div>
            <div>
              <button
                v-if="sourceRows.length < 8"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="addSourceRow"
              >
                + 添加公开来源
              </button>
            </div>
          </div>
        </template>
      </FieldRow>

      <!-- Common Footer -->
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
            v-model="noteText"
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

.scs-gentle-warning {
  margin-block-end: 18px;
  padding: 12px 14px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text);
  font-size: 13px;
  line-height: 1.55;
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

.scs-row-2col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  margin-block-end: 18px;
}

.scs-row-2col :deep(.scs-field-row) {
  margin-block-end: 0;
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

.scs-radio-card--stack {
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 4px;
  padding: 10px 14px;
}

.scs-radio-card__top {
  display: flex;
  align-items: center;
  gap: 8px;
}

.scs-radio-card__desc {
  font-size: 12px;
  color: var(--scs-text-subtle);
  font-weight: 450;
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

.scs-tag-input-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-tag-input-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
}

.scs-preset-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-preset-row__label {
  font-size: 12px;
  color: var(--scs-text-subtle);
}

.scs-preset-btn {
  padding: 2px 8px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 12px;
  cursor: pointer;
}

.scs-preset-btn:hover:not(:disabled) {
  border-color: var(--scs-brand);
  color: var(--scs-brand);
}

.scs-preset-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.scs-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-chip {
  padding-right: 4px;
}

.scs-chip__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  font-size: 14px;
  cursor: pointer;
}

.scs-sources-editor {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-sources-editor__row {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.2fr) auto;
  gap: 8px;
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
  .scs-row-2col,
  .scs-radio-cards--2,
  .scs-sources-editor__row {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-radio-card {
    min-height: 44px;
  }

  .scs-preset-btn {
    min-height: 36px;
    padding: 4px 10px;
  }
}
</style>
