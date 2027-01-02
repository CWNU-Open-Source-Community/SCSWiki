<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { eventTopics, type PayloadOf } from '@scswiki/shared/contracts/submissions';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { quickCodeOf } from '@scswiki/shared/quick-codes';
import { eventSchema } from '../../../event-schema';
import { eventKinds } from '../../../events';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError } from '../../api/client';
import type { ExplainedMarkdownIssue } from '../../api/markdown-check';
import { useSession } from '../composables/useSession';
import { useSubmissionDraft } from '../composables/useSubmissionDraft';
import FieldRow from '../ui/FieldRow.vue';
import FormShell from '../ui/FormShell.vue';
import FormTypeTabs from '../ui/FormTypeTabs.vue';
import MarkdownEditor from '../ui/MarkdownEditor.vue';
import StateBlock from '../ui/StateBlock.vue';

const RESERVED_EVENT_SLUGS = new Set(['index', 'research', 'contribute']);
const RESERVED_SIDEBAR_TITLES = new Set([
  '活动与竞赛',
  '探索活动',
  '收录研究与名称核验',
  '活动与竞赛收录研究及名称核验',
  '推荐活动与补充经验',
  '竞赛学习指南',
]);

const ARTWORK_OPTIONS: ReadonlyArray<{
  value: PayloadOf<'event_entry'>['event']['artworkSymbol'];
  label: string;
  desc: string;
}> = [
  { value: 'code', label: '代码与算法', desc: '程序设计、软件工程类' },
  { value: 'data', label: '数据与智能', desc: 'AI、大数据与数学建模' },
  { value: 'project', label: '系统与工程', desc: '操作系统、安全与硬件' },
  { value: 'book', label: '开源与社区', desc: '文档共建与开源训练营' },
];

const FIELD_LABELS: Record<string, string> = {
  title: '活动名称',
  slug: '页面地址标识',
  organizer: '主办方',
  description: '一句话介绍',
  'event.kind': '活动类型',
  'event.scope': '收录方式',
  'event.aliases': '简称与别名',
  'event.topic': '实践方向',
  'event.eyebrow': '封面短标题',
  'event.tags': '标签',
  'event.schedule': '时间说明',
  'event.registrationOpen': '报名开始时间',
  'event.registrationClose': '报名截止时间',
  'event.start': '活动开始时间',
  'event.end': '活动结束时间',
  'event.officialUrl': '官方网站',
  'event.overview.format': '参与形式',
  'event.overview.focus': '主要内容',
  'event.overview.preparation': '建议基础',
  'event.overview.deliverable': '学习成果',
  'event.artworkSymbol': '封面图示',
  body: '活动介绍正文',
  references: '参考资料名称',
  sourceUrls: '核验链接',
  note: '给审核员的说明',
  confirmPrivacy: '个人信息脱敏确认',
  confirmLicense: 'CC BY-SA 4.0 协议确认',
};

function createInitialPayload(): PayloadOf<'event_entry'> {
  return {
    type: 'event_entry',
    title: '',
    slug: '',
    organizer: '',
    description: '',
    event: {
      kind: '学科竞赛',
      scope: 'series',
      aliases: [],
      topic: '程序设计',
      eyebrow: '',
      tags: [],
      beginner: false,
      schedule: '',
      overview: {
        format: '',
        focus: '',
        preparation: '',
        deliverable: '',
      },
      artworkSymbol: 'code',
    },
    body: '',
    references: [],
    sourceUrls: [],
    note: undefined,
  };
}

const session = useSession();

const draft = useSubmissionDraft({
  type: 'event_entry',
  contextKey: 'new',
  initial: createInitialPayload,
});

const editorRef = ref<InstanceType<typeof MarkdownEditor> | null>(null);
const slugTouched = ref(false);
const aliasDraft = ref('');
const tagDraft = ref('');
const referenceRows = ref<string[]>(['']);
const sourceUrlRows = ref<string[]>(['']);
const markdownIssues = ref<ExplainedMarkdownIssue[]>([]);

const existingEventSlugs = ref<Set<string>>(new Set());
const existingEventTitles = ref<Set<string>>(new Set(RESERVED_SIDEBAR_TITLES));

const confirmPrivacy = ref(false);
const confirmLicense = ref(false);
const submitting = ref(false);
const cooldownSeconds = ref(0);
const actionError = ref<string | null>(null);
const loginRequiredBanner = ref(false);
const submittedResult = ref<SubmissionDetail | null>(null);

function syncRowsFromPayload(): void {
  const refs = draft.value.value.references;
  referenceRows.value = refs.length > 0 ? [...refs] : [''];
  const urls = draft.value.value.sourceUrls;
  sourceUrlRows.value = urls.length > 0 ? [...urls] : [''];
  if (draft.value.value.slug) {
    slugTouched.value = true;
  }
}

syncRowsFromPayload();

watch(
  () => draft.remoteDetail.value,
  () => {
    syncRowsFromPayload();
  },
);

watch(
  () => draft.restored.value,
  (isRestored) => {
    if (isRestored) {
      syncRowsFromPayload();
    }
  },
);

function syncReferencesToPayload(): void {
  draft.value.value.references = referenceRows.value.map((r) => r.trim()).filter(Boolean);
  draft.clearFieldError('references');
}

function syncSourceUrlsToPayload(): void {
  draft.value.value.sourceUrls = sourceUrlRows.value.map((u) => u.trim()).filter(Boolean);
  draft.clearFieldError('sourceUrls');
}

function suggestSlugFromTitle(rawTitle: string): string {
  return rawTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
}

function handleTitleInput(): void {
  draft.clearFieldError('title');
  if (!slugTouched.value) {
    const candidate = suggestSlugFromTitle(draft.value.value.title);
    if (candidate.length >= 2) {
      draft.value.value.slug = candidate;
    }
  }
}

function handleSlugInput(): void {
  slugTouched.value = true;
  draft.clearFieldError('slug');
}

function shanghaiIsoToLocalInput(iso?: string): string {
  if (!iso) return '';
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/.exec(iso.trim());
  if (match?.[1]) return match[1];
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const shanghai = new Date(ms + 8 * 60 * 60 * 1000);
  return shanghai.toISOString().slice(0, 16);
}

function localInputToShanghaiIso(localVal: string): string | undefined {
  const trimmed = localVal.trim();
  if (!trimmed) return undefined;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match?.[1]) return undefined;
  const seconds = match[2] ?? '00';
  return `${match[1]}:${seconds}+08:00`;
}

const registrationOpenLocal = computed({
  get: () => shanghaiIsoToLocalInput(draft.value.value.event.registrationOpen),
  set: (val: string) => {
    const iso = localInputToShanghaiIso(val);
    if (iso) draft.value.value.event.registrationOpen = iso;
    else delete draft.value.value.event.registrationOpen;
    draft.clearFieldError('event.registrationOpen');
    draft.clearFieldError('event.registrationClose');
  },
});

const registrationCloseLocal = computed({
  get: () => shanghaiIsoToLocalInput(draft.value.value.event.registrationClose),
  set: (val: string) => {
    const iso = localInputToShanghaiIso(val);
    if (iso) draft.value.value.event.registrationClose = iso;
    else delete draft.value.value.event.registrationClose;
    draft.clearFieldError('event.registrationClose');
  },
});

const startLocal = computed({
  get: () => shanghaiIsoToLocalInput(draft.value.value.event.start),
  set: (val: string) => {
    const iso = localInputToShanghaiIso(val);
    if (iso) draft.value.value.event.start = iso;
    else delete draft.value.value.event.start;
    draft.clearFieldError('event.start');
    draft.clearFieldError('event.end');
  },
});

const endLocal = computed({
  get: () => shanghaiIsoToLocalInput(draft.value.value.event.end),
  set: (val: string) => {
    const iso = localInputToShanghaiIso(val);
    if (iso) draft.value.value.event.end = iso;
    else delete draft.value.value.event.end;
    draft.clearFieldError('event.end');
  },
});

const officialUrlValue = computed({
  get: () => draft.value.value.event.officialUrl ?? '',
  set: (val: string) => {
    const trimmed = val.trim();
    if (trimmed) draft.value.value.event.officialUrl = trimmed;
    else delete draft.value.value.event.officialUrl;
    draft.clearFieldError('event.officialUrl');
  },
});

const noteValue = computed({
  get: () => draft.value.value.note ?? '',
  set: (val: string) => {
    draft.value.value.note = val ? val : undefined;
    draft.clearFieldError('note');
  },
});

watch(
  () => draft.value.value.event.scope,
  (nextScope) => {
    if (nextScope === 'series') {
      delete draft.value.value.event.registrationOpen;
      delete draft.value.value.event.registrationClose;
      delete draft.value.value.event.start;
      delete draft.value.value.event.end;
      draft.clearFieldError('event.registrationOpen');
      draft.clearFieldError('event.registrationClose');
      draft.clearFieldError('event.start');
      draft.clearFieldError('event.end');
    }
  },
);

function commitAlias(): void {
  const clean = aliasDraft.value.normalize('NFC').trim();
  if (!clean) return;
  if (draft.value.value.event.aliases.length >= 6) {
    draft.setFieldErrors({ 'event.aliases': '简称与别名最多添加 6 个' });
    return;
  }
  if (clean.length > 40 || /[<>{}`]/.test(clean)) {
    draft.setFieldErrors({ 'event.aliases': '单个别名需在 1–40 字以内且不含特殊标记字符' });
    return;
  }
  if (!draft.value.value.event.aliases.includes(clean)) {
    draft.value.value.event.aliases = [...draft.value.value.event.aliases, clean];
  }
  aliasDraft.value = '';
  draft.clearFieldError('event.aliases');
}

function handleAliasKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    commitAlias();
  }
}

function removeAlias(index: number): void {
  draft.value.value.event.aliases = draft.value.value.event.aliases.filter((_, i) => i !== index);
}

function commitTag(): void {
  const clean = tagDraft.value.normalize('NFC').trim();
  if (!clean) return;
  if (draft.value.value.event.tags.length >= 4) {
    draft.setFieldErrors({ 'event.tags': '标签最多添加 4 个' });
    return;
  }
  if (clean.length > 12 || /[<>{}`]/.test(clean)) {
    draft.setFieldErrors({ 'event.tags': '单个标签需在 1–12 字以内且不含特殊标记字符' });
    return;
  }
  if (!draft.value.value.event.tags.includes(clean)) {
    draft.value.value.event.tags = [...draft.value.value.event.tags, clean];
  }
  tagDraft.value = '';
  draft.clearFieldError('event.tags');
}

function handleTagKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault();
    commitTag();
  }
}

function removeTag(index: number): void {
  draft.value.value.event.tags = draft.value.value.event.tags.filter((_, i) => i !== index);
}

function addReferenceRow(): void {
  if (referenceRows.value.length < 10) {
    referenceRows.value.push('');
  }
}

function removeReferenceRow(idx: number): void {
  if (referenceRows.value.length <= 1) {
    referenceRows.value = [''];
  } else {
    referenceRows.value.splice(idx, 1);
  }
  syncReferencesToPayload();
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

async function loadExistingEventRegistry(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const res = await fetch(withSiteBase('/page-source/manifest.json'));
    if (!res.ok) return;
    const data = (await res.json()) as {
      pages?: Record<string, { title?: string }>;
    };
    if (!data.pages) return;
    const slugs = new Set<string>();
    const titles = new Set<string>(RESERVED_SIDEBAR_TITLES);
    for (const [relPath, entry] of Object.entries(data.pages)) {
      if (relPath.startsWith('events/') && relPath.endsWith('.md')) {
        const slug = relPath.slice('events/'.length, -'.md'.length);
        slugs.add(slug);
        if (entry.title) {
          titles.add(entry.title.normalize('NFC').trim());
        }
      }
    }
    existingEventSlugs.value = slugs;
    existingEventTitles.value = titles;
  } catch {
    // Non-fatal: quickCodeOf still guards all built-in event slugs synchronously.
  }
}

function checkEventCustomRules(): Record<string, string> {
  const custom: Record<string, string> = {};
  const payload = draft.value.value;

  const cleanTitle = payload.title.normalize('NFC').trim();
  if (cleanTitle && existingEventTitles.value.has(cleanTitle)) {
    custom.title = '知识库中已存在同名的活动或固定栏目，请勿重复创建，或改用“修订现有词条”';
  }

  const cleanSlug = payload.slug.trim();
  if (cleanSlug) {
    if (
      RESERVED_EVENT_SLUGS.has(cleanSlug) ||
      existingEventSlugs.value.has(cleanSlug) ||
      quickCodeOf(`/events/${cleanSlug}`) !== null
    ) {
      custom.slug = '该活动页面地址已存在或为系统保留名称，请更换另一个英文短横线标识';
    }
  }

  // F4.2: Reuse docs/.vitepress/event-schema.ts single source of truth for date ordering & scope rules.
  const ev = payload.event;
  const schemaCandidate = {
    kind: ev.kind,
    scope: ev.scope,
    eyebrow: ev.eyebrow.trim() || '占位短标',
    cover: 'code' as const,
    tags: ev.tags.length > 0 ? ev.tags : ['占位'],
    beginner: ev.beginner,
    schedule: ev.schedule.trim() || '待主办方公布',
    checked: '2026-12-26',
    order: 1,
    registrationOpen: ev.registrationOpen,
    registrationClose: ev.registrationClose,
    start: ev.start,
    end: ev.end,
  };
  const parsedEvent = eventSchema.safeParse(schemaCandidate);
  if (!parsedEvent.success) {
    for (const issue of parsedEvent.error.issues) {
      if (issue.message.includes('截止时间')) {
        custom['event.registrationClose'] = issue.message;
      } else if (issue.message.includes('顺序错误')) {
        if (
          ev.registrationOpen &&
          ev.registrationClose &&
          Date.parse(ev.registrationOpen) >= Date.parse(ev.registrationClose)
        ) {
          custom['event.registrationClose'] = '报名截止时间必须晚于报名开始时间';
        }
        if (ev.start && ev.end && Date.parse(ev.start) >= Date.parse(ev.end)) {
          custom['event.end'] = '活动结束时间必须晚于活动开始时间';
        }
      } else if (issue.message.includes('常设入口')) {
        custom['event.scope'] = issue.message;
      }
    }
  }

  if (payload.references.some((refName) => /https?:\/\/|\bwww\./i.test(refName))) {
    custom.references =
      '参考资料名称请只填写通知或章程标题，不要包含网址；链接请填写在下方“核验链接”';
  }

  if (markdownIssues.value.length > 0) {
    custom.body = `活动介绍正文存在 ${markdownIssues.value.length} 处格式或安全问题：${markdownIssues.value[0]!.message}`;
  }

  return custom;
}

function validateDatesOnBlur(): void {
  const custom = checkEventCustomRules();
  draft.clearFieldError('event.registrationOpen');
  draft.clearFieldError('event.registrationClose');
  draft.clearFieldError('event.start');
  draft.clearFieldError('event.end');
  const dateErrors: Record<string, string> = {};
  for (const k of [
    'event.registrationOpen',
    'event.registrationClose',
    'event.start',
    'event.end',
  ]) {
    if (custom[k]) dateErrors[k] = custom[k]!;
  }
  if (Object.keys(dateErrors).length > 0) {
    draft.setFieldErrors(dateErrors);
  }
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
  if (aliasDraft.value.trim()) commitAlias();
  if (tagDraft.value.trim()) commitTag();
  syncReferencesToPayload();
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
  if (aliasDraft.value.trim()) commitAlias();
  if (tagDraft.value.trim()) commitTag();
  syncReferencesToPayload();
  syncSourceUrlsToPayload();

  if (editorRef.value) {
    markdownIssues.value = await editorRef.value.runCheck();
  }

  const zodOk = draft.validate();
  const customErrors = checkEventCustomRules();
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
  slugTouched.value = false;
  aliasDraft.value = '';
  tagDraft.value = '';
  referenceRows.value = [''];
  sourceUrlRows.value = [''];
  markdownIssues.value = [];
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
  void loadExistingEventRegistry();
});
</script>

<template>
  <div class="scs-form-view">
    <template v-if="!apiAvailable">
      <FormTypeTabs current="event_entry" />
      <div class="scs-form-view__disabled">
        <StateBlock state="disabled" />
      </div>
    </template>

    <template v-else-if="submittedResult">
      <FormTypeTabs current="event_entry" />
      <section class="scs-card scs-submit-done" role="status">
        <div class="scs-submit-done__badge" aria-hidden="true">✓</div>
        <h2 class="scs-submit-done__title">竞赛与活动词条已提交审核</h2>
        <p class="scs-submit-done__desc">
          工单 <strong>{{ submittedResult.title }}</strong
          >（编号
          <span class="scs-mono">#{{ submittedResult.id.slice(0, 8) }}</span>
          ）已进入审核队列。通过审核后将以“待核验”词条形式发布至活动与竞赛专栏，并同步更新搜索口令。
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
            继续提交其他活动
          </button>
          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--secondary">
            返回共建中心
          </a>
        </div>
      </section>
    </template>

    <FormShell
      v-else
      type="event_entry"
      title="推荐竞赛与活动词条"
      subtitle="补充面向高校学生的公开学科竞赛、开源实践活动或社区共建项目"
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
        <FormTypeTabs current="event_entry" :active-draft="draft.remoteDetail.value" />
      </template>

      <div
        v-if="
          (session.status.value === 'anonymous' || loginRequiredBanner) && !draft.authExpired.value
        "
        class="scs-anon-banner"
        role="status"
      >
        <span>登录后即可提交审核，当前填写的内容会自动保存在本机。</span>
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

      <div class="scs-row-2col">
        <FieldRow
          id="title"
          label="活动名称"
          required
          help="4–60 字，请填写主办方使用的完整正式名称。"
          :error="draft.errors.value.title"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="draft.value.value.title"
              name="title"
              type="text"
              class="scs-input"
              minlength="4"
              maxlength="60"
              required
              placeholder="例如：第十七届蓝桥杯全国软件和信息技术专业人才大赛"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="handleTitleInput"
              @blur="
                draft.validateField('title');
                draft.setFieldErrors(
                  checkEventCustomRules().title ? { title: checkEventCustomRules().title! } : {},
                );
              "
            />
          </template>
        </FieldRow>

        <FieldRow
          id="slug"
          label="页面地址"
          required
          help="英文小写字母、数字与短横线（如 lanqiao-2027），发布后不可更改。"
          :error="draft.errors.value.slug"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="draft.value.value.slug"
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
              placeholder="例如：lanqiao-2027"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="handleSlugInput"
              @blur="
                draft.validateField('slug');
                draft.setFieldErrors(
                  checkEventCustomRules().slug ? { slug: checkEventCustomRules().slug! } : {},
                );
              "
            />
          </template>
        </FieldRow>
      </div>

      <div class="scs-row-2col">
        <FieldRow
          id="organizer"
          label="主办方"
          required
          help="2–60 字，发布后正文首行自动显示为“主办方：…”。"
          :error="draft.errors.value.organizer"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="draft.value.value.organizer"
              name="organizer"
              type="text"
              class="scs-input"
              minlength="2"
              maxlength="60"
              required
              placeholder="例如：工业和信息化部人才交流中心"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="draft.clearFieldError('organizer')"
              @blur="draft.validateField('organizer')"
            />
          </template>
        </FieldRow>

        <FieldRow
          id="event-topic"
          label="实践方向"
          required
          help="用于活动目录筛选与主题分类。"
          :error="draft.errors.value['event.topic']"
        >
          <template #default="{ id, describedBy, invalid }">
            <select
              :id="id"
              v-model="draft.value.value.event.topic"
              name="event.topic"
              class="scs-select"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
            >
              <option v-for="topic in eventTopics" :key="topic" :value="topic">
                {{ topic }}
              </option>
            </select>
          </template>
        </FieldRow>
      </div>

      <FieldRow
        id="description"
        label="一句话介绍"
        required
        help="10–80 字，概括活动定位、面向群体与核心形式。"
        :error="draft.errors.value.description"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="draft.value.value.description"
            name="description"
            type="text"
            class="scs-input"
            minlength="10"
            maxlength="80"
            required
            placeholder="例如：面向全国高校本科生的个人算法与软件开发学科竞赛，分省赛与全国总决赛两级。"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @input="draft.clearFieldError('description')"
            @blur="draft.validateField('description')"
          />
        </template>
      </FieldRow>

      <div class="scs-row-2col">
        <fieldset class="scs-fieldset" data-field="event.kind">
          <legend class="scs-fieldset__legend">
            <span>活动类型</span>
            <span class="scs-field-row__req" aria-hidden="true">*</span>
          </legend>
          <div class="scs-radio-cards scs-radio-cards--3">
            <label
              v-for="k in eventKinds"
              :key="k"
              class="scs-radio-card"
              :class="{ 'is-selected': draft.value.value.event.kind === k }"
            >
              <input
                v-model="draft.value.value.event.kind"
                type="radio"
                name="event.kind"
                :value="k"
              />
              <span class="scs-radio-card__label">{{ k }}</span>
            </label>
          </div>
        </fieldset>

        <fieldset class="scs-fieldset" data-field="event.scope">
          <legend class="scs-fieldset__legend">
            <span>收录方式</span>
            <span class="scs-field-row__req" aria-hidden="true">*</span>
          </legend>
          <div class="scs-radio-cards scs-radio-cards--2">
            <label
              class="scs-radio-card"
              :class="{ 'is-selected': draft.value.value.event.scope === 'series' }"
            >
              <input
                v-model="draft.value.value.event.scope"
                type="radio"
                name="event.scope"
                value="series"
              />
              <span class="scs-radio-card__label">常设活动（每年举办）</span>
            </label>
            <label
              class="scs-radio-card"
              :class="{ 'is-selected': draft.value.value.event.scope === 'edition' }"
            >
              <input
                v-model="draft.value.value.event.scope"
                type="radio"
                name="event.scope"
                value="edition"
              />
              <span class="scs-radio-card__label">具体一届（含届次日程）</span>
            </label>
          </div>
          <p class="scs-field-row__help">每年都办、当前届次时间未定时请选“常设活动”。</p>
        </fieldset>
      </div>

      <div class="scs-row-2col">
        <FieldRow
          id="event-eyebrow"
          label="封面短标题"
          required
          help="1–20 字，展示在活动卡片左上角（如：学科竞赛 · 算法）。"
          :error="draft.errors.value['event.eyebrow']"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="draft.value.value.event.eyebrow"
              name="event.eyebrow"
              type="text"
              class="scs-input"
              minlength="1"
              maxlength="20"
              required
              placeholder="例如：学科竞赛 · 算法编程"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="draft.clearFieldError('event.eyebrow')"
              @blur="draft.validateField('event.eyebrow')"
            />
          </template>
        </FieldRow>

        <FieldRow
          id="event-schedule"
          label="时间说明"
          required
          help="2–40 字；若时间未定请写“待主办方公布”。"
          :error="draft.errors.value['event.schedule']"
        >
          <template #default="{ id, describedBy, invalid }">
            <input
              :id="id"
              v-model="draft.value.value.event.schedule"
              name="event.schedule"
              type="text"
              class="scs-input"
              minlength="2"
              maxlength="40"
              required
              placeholder="例如：每年 10 月报名，次年 4 月省赛"
              :aria-describedby="describedBy"
              :aria-invalid="invalid ? 'true' : 'false'"
              @input="draft.clearFieldError('event.schedule')"
              @blur="draft.validateField('event.schedule')"
            />
          </template>
        </FieldRow>
      </div>

      <!-- Aliases (1-6) & Tags (1-4) -->
      <div class="scs-row-2col">
        <FieldRow
          id="event-aliases"
          label="简称与别名"
          required
          help="1–6 个（每项 1–40 字），输入后按回车或点击“添加”，便于同学搜索。"
          :error="draft.errors.value['event.aliases']"
        >
          <template #default="{ id, describedBy, invalid }">
            <div class="scs-tag-input-box">
              <div class="scs-tag-input-row">
                <input
                  :id="id"
                  v-model="aliasDraft"
                  name="event.aliases"
                  type="text"
                  class="scs-input"
                  maxlength="40"
                  placeholder="如：蓝桥杯、Lanqiao"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : 'false'"
                  @keydown="handleAliasKeydown"
                  @blur="commitAlias"
                />
                <button type="button" class="scs-btn scs-btn--secondary" @click="commitAlias">
                  添加
                </button>
              </div>
              <div v-if="draft.value.value.event.aliases.length > 0" class="scs-chip-list">
                <span
                  v-for="(alias, idx) in draft.value.value.event.aliases"
                  :key="`${alias}-${idx}`"
                  class="scs-tag scs-tag--brand scs-chip"
                >
                  <span>{{ alias }}</span>
                  <button
                    type="button"
                    class="scs-chip__remove"
                    :aria-label="`移除别名 ${alias}`"
                    @click="removeAlias(idx)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </div>
          </template>
        </FieldRow>

        <FieldRow
          id="event-tags"
          label="标签"
          required
          help="1–4 个简短特征标签（每项 1–12 字），输入后按回车或点击“添加”。"
          :error="draft.errors.value['event.tags']"
        >
          <template #default="{ id, describedBy, invalid }">
            <div class="scs-tag-input-box">
              <div class="scs-tag-input-row">
                <input
                  :id="id"
                  v-model="tagDraft"
                  name="event.tags"
                  type="text"
                  class="scs-input"
                  maxlength="12"
                  placeholder="如：算法、个人赛、C/C++"
                  :aria-describedby="describedBy"
                  :aria-invalid="invalid ? 'true' : 'false'"
                  @keydown="handleTagKeydown"
                  @blur="commitTag"
                />
                <button type="button" class="scs-btn scs-btn--secondary" @click="commitTag">
                  添加
                </button>
              </div>
              <div v-if="draft.value.value.event.tags.length > 0" class="scs-chip-list">
                <span
                  v-for="(tag, idx) in draft.value.value.event.tags"
                  :key="`${tag}-${idx}`"
                  class="scs-tag scs-tag--indigo scs-chip"
                >
                  <span>{{ tag }}</span>
                  <button
                    type="button"
                    class="scs-chip__remove"
                    :aria-label="`移除标签 ${tag}`"
                    @click="removeTag(idx)"
                  >
                    ×
                  </button>
                </span>
              </div>
            </div>
          </template>
        </FieldRow>
      </div>

      <div class="scs-beginner-box">
        <label class="scs-check-item" for="event-beginner">
          <input
            id="event-beginner"
            v-model="draft.value.value.event.beginner"
            name="event.beginner"
            type="checkbox"
          />
          <span>
            <strong>适合新手入门</strong>
            <span class="scs-beginner-note">（本站学习路线建议，不代表主办方参赛资格限制）</span>
          </span>
        </label>
      </div>

      <!-- Edition-only 4 datetime-local fields (serialized as +08:00, validated via eventSchema) -->
      <fieldset v-if="draft.value.value.event.scope === 'edition'" class="scs-edition-dates">
        <legend class="scs-fieldset__legend">
          当届时间节点（北京时间 UTC+08:00，选填有公开通知依据的时间）
        </legend>
        <p class="scs-field-row__help">
          填写“报名开始”时必须同时填写“报名截止”，且截止/结束时间必须晚于开始时间。
        </p>
        <div class="scs-row-2col scs-dates-grid">
          <FieldRow
            id="event-registrationOpen"
            label="报名开始"
            :error="draft.errors.value['event.registrationOpen']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="registrationOpenLocal"
                name="event.registrationOpen"
                type="datetime-local"
                class="scs-input scs-tabular"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @blur="validateDatesOnBlur"
              />
            </template>
          </FieldRow>

          <FieldRow
            id="event-registrationClose"
            label="报名截止"
            :required="Boolean(draft.value.value.event.registrationOpen)"
            :error="draft.errors.value['event.registrationClose']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="registrationCloseLocal"
                name="event.registrationClose"
                type="datetime-local"
                class="scs-input scs-tabular"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @blur="validateDatesOnBlur"
              />
            </template>
          </FieldRow>

          <FieldRow id="event-start" label="活动开始" :error="draft.errors.value['event.start']">
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="startLocal"
                name="event.start"
                type="datetime-local"
                class="scs-input scs-tabular"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @blur="validateDatesOnBlur"
              />
            </template>
          </FieldRow>

          <FieldRow id="event-end" label="活动结束" :error="draft.errors.value['event.end']">
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="endLocal"
                name="event.end"
                type="datetime-local"
                class="scs-input scs-tabular"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @blur="validateDatesOnBlur"
              />
            </template>
          </FieldRow>
        </div>
      </fieldset>

      <FieldRow
        id="event-officialUrl"
        label="官方网站"
        help="选填，仅支持 https:// 官方网站地址（活动正文内禁止直接粘贴网址）。"
        :error="draft.errors.value['event.officialUrl']"
      >
        <template #default="{ id, describedBy, invalid }">
          <input
            :id="id"
            v-model="officialUrlValue"
            name="event.officialUrl"
            type="url"
            class="scs-input"
            placeholder="https://..."
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : 'false'"
            @blur="draft.validateField('event.officialUrl')"
          />
        </template>
      </FieldRow>

      <!-- Overview 2x2 Grid -->
      <fieldset class="scs-fieldset">
        <legend class="scs-fieldset__legend">
          <span>活动核心要素概览</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <div class="scs-row-2col scs-overview-grid">
          <FieldRow
            id="event-overview-format"
            label="参与形式"
            required
            help="2–40 字（如：个人机试 / 三人组队）"
            :error="draft.errors.value['event.overview.format']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="draft.value.value.event.overview.format"
                name="event.overview.format"
                type="text"
                class="scs-input"
                minlength="2"
                maxlength="40"
                required
                placeholder="例如：个人线上/线下机试"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('event.overview.format')"
                @blur="draft.validateField('event.overview.format')"
              />
            </template>
          </FieldRow>

          <FieldRow
            id="event-overview-focus"
            label="主要内容"
            required
            help="2–40 字（如：基础算法与数据结构）"
            :error="draft.errors.value['event.overview.focus']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="draft.value.value.event.overview.focus"
                name="event.overview.focus"
                type="text"
                class="scs-input"
                minlength="2"
                maxlength="40"
                required
                placeholder="例如：程序设计、数据结构与算法"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('event.overview.focus')"
                @blur="draft.validateField('event.overview.focus')"
              />
            </template>
          </FieldRow>

          <FieldRow
            id="event-overview-preparation"
            label="建议基础"
            required
            help="2–40 字（如：熟悉一门编程语言）"
            :error="draft.errors.value['event.overview.preparation']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="draft.value.value.event.overview.preparation"
                name="event.overview.preparation"
                type="text"
                class="scs-input"
                minlength="2"
                maxlength="40"
                required
                placeholder="例如：掌握 C/C++、Java 或 Python 基础语法"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('event.overview.preparation')"
                @blur="draft.validateField('event.overview.preparation')"
              />
            </template>
          </FieldRow>

          <FieldRow
            id="event-overview-deliverable"
            label="学习成果"
            required
            help="2–40 字（如：提升编码与解题能力）"
            :error="draft.errors.value['event.overview.deliverable']"
          >
            <template #default="{ id, describedBy, invalid }">
              <input
                :id="id"
                v-model="draft.value.value.event.overview.deliverable"
                name="event.overview.deliverable"
                type="text"
                class="scs-input"
                minlength="2"
                maxlength="40"
                required
                placeholder="例如：历年真题题解沉淀与算法实战经验"
                :aria-describedby="describedBy"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="draft.clearFieldError('event.overview.deliverable')"
                @blur="draft.validateField('event.overview.deliverable')"
              />
            </template>
          </FieldRow>
        </div>
      </fieldset>

      <!-- Artwork Symbol Radio Cards -->
      <fieldset class="scs-fieldset" data-field="event.artworkSymbol">
        <legend class="scs-fieldset__legend">
          <span>封面图示</span>
          <span class="scs-field-row__req" aria-hidden="true">*</span>
        </legend>
        <p class="scs-field-row__help">
          站内统一绘制学术主题几何图示，暂不接受上传外部海报或官方商标。
        </p>
        <div class="scs-radio-cards scs-radio-cards--4">
          <label
            v-for="art in ARTWORK_OPTIONS"
            :key="art.value"
            class="scs-radio-card scs-radio-card--stack"
            :class="{ 'is-selected': draft.value.value.event.artworkSymbol === art.value }"
          >
            <div class="scs-radio-card__top">
              <input
                v-model="draft.value.value.event.artworkSymbol"
                type="radio"
                name="event.artworkSymbol"
                :value="art.value"
              />
              <span class="scs-radio-card__label">{{ art.label }}</span>
            </div>
            <span class="scs-radio-card__desc">{{ art.desc }}</span>
          </label>
        </div>
      </fieldset>

      <!-- Event Markdown Body (eventPage: true -> raw URLs banned!) -->
      <FieldRow
        id="body"
        label="活动介绍"
        required
        help="80–6000 字 Markdown，仅使用 ## 与 ### 小标题。严禁在正文中粘贴 http(s):// 或 www. 网址，外部网址请填在“官方网站”或“核验链接”。"
        :error="draft.errors.value.body"
      >
        <template #default="{ id, describedBy, invalid }">
          <MarkdownEditor
            :id="id"
            ref="editorRef"
            v-model="draft.value.value.body"
            name="body"
            :event-page="true"
            allowed-headings="h2-h3"
            :min-length="80"
            :max-length="6000"
            :rows="10"
            :described-by="describedBy"
            :invalid="invalid"
            placeholder="## 活动简介与赛道设置&#10;&#10;介绍赛事背景、主要组别与校内常见参与方式……&#10;&#10;## 备赛建议&#10;&#10;梳理准备节奏与推荐学习路线（请勿粘贴裸网址）……"
            @update:model-value="draft.clearFieldError('body')"
            @issues-change="
              (found) => {
                markdownIssues = found;
              }
            "
            @blur="draft.validateField('body')"
          />
        </template>
      </FieldRow>

      <!-- References (1-10 names, no URLs) -->
      <FieldRow
        id="references"
        label="参考资料名称"
        required
        help="1–10 项（每项 2–80 字），仅填写官方章程或通知标题名称，切勿包含 URL。"
        :error="draft.errors.value.references"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-list-editor">
            <div v-for="(_, idx) in referenceRows" :key="`ref-${idx}`" class="scs-list-editor__row">
              <input
                :id="idx === 0 ? id : `references-${idx}`"
                v-model="referenceRows[idx]"
                :name="`references.${idx}`"
                :aria-label="`参考资料名称第 ${idx + 1} 项`"
                type="text"
                class="scs-input"
                maxlength="80"
                placeholder="例如：第十七届蓝桥杯全国软件和信息技术专业人才大赛章程"
                :aria-describedby="idx === 0 ? describedBy : undefined"
                :aria-invalid="invalid ? 'true' : 'false'"
                @input="syncReferencesToPayload"
                @blur="syncReferencesToPayload"
              />
              <button
                v-if="referenceRows.length > 1"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="removeReferenceRow(idx)"
              >
                移除
              </button>
            </div>
            <div>
              <button
                v-if="referenceRows.length < 10"
                type="button"
                class="scs-btn scs-btn--secondary"
                @click="addReferenceRow"
              >
                + 添加参考资料名称
              </button>
            </div>
          </div>
        </template>
      </FieldRow>

      <!-- Source URLs (1-5 https://, reviewer only) -->
      <FieldRow
        id="sourceUrls"
        label="核验链接"
        required
        help="1–5 条 https:// 官方通知或权威页面链接，仅供审核员核验事实，不会出现在公开页面上。"
        :error="draft.errors.value.sourceUrls"
      >
        <template #default="{ id, describedBy, invalid }">
          <div class="scs-list-editor">
            <div v-for="(_, idx) in sourceUrlRows" :key="`src-${idx}`" class="scs-list-editor__row">
              <input
                :id="idx === 0 ? id : `sourceUrls-${idx}`"
                v-model="sourceUrlRows[idx]"
                :name="`sourceUrls.${idx}`"
                :aria-label="`核验链接第 ${idx + 1} 条`"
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
                + 添加核验链接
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
            v-model="noteValue"
            name="note"
            class="scs-textarea"
            rows="2"
            maxlength="500"
            placeholder="如有校内报名群或组织学院补充说明可在此备注（选填）"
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

.scs-row-2col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  margin-block-end: 18px;
}

.scs-row-2col :deep(.scs-field-row) {
  margin-block-end: 0;
}

.scs-overview-grid,
.scs-dates-grid {
  margin-block-end: 0;
  margin-top: 4px;
}

.scs-edition-dates {
  margin: 0 0 18px;
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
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

.scs-row-2col > .scs-fieldset {
  margin-block-end: 0;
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

.scs-radio-cards--3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.scs-radio-cards--4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.scs-radio-card {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 11px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-size: 13px;
  font-weight: 520;
  line-height: 1.35;
  cursor: pointer;
}

.scs-radio-card--stack {
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 4px;
}

.scs-radio-card__top {
  display: flex;
  align-items: center;
  gap: 7px;
}

.scs-radio-card__desc {
  font-size: 11.5px;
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
  width: 15px;
  height: 15px;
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
  line-height: 1;
  cursor: pointer;
}

.scs-chip__remove:hover {
  background: rgba(0, 0, 0, 0.08);
}

.scs-beginner-box {
  margin-block-end: 18px;
  padding: 10px 12px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-alt);
}

.scs-beginner-note {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
  margin-left: 4px;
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
  .scs-radio-cards--4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .scs-row-2col,
  .scs-radio-cards--2,
  .scs-radio-cards--3,
  .scs-radio-cards--4 {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-radio-card {
    min-height: 44px;
  }
}
</style>
