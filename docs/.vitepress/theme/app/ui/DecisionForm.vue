<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue';
import {
  approveRequestSchema,
  publicNameSchema,
  reviewNoteRequestSchema,
  type AdminSubmissionDetail,
  type ApproveInput,
  type ReviewNoteInput,
} from '@scswiki/shared/contracts/admin';
import { pointTiers, type PointReason } from '@scswiki/shared/points';
import {
  validateCommunityMarkdownAsync,
  type ExplainedMarkdownIssue,
} from '../../api/markdown-check';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import { SUBMISSION_STATUS_LABELS } from './ReviewShell.vue';

const props = defineProps<{
  submission: AdminSubmissionDetail;
  pending: boolean;
}>();

const emit = defineEmits<{
  approve: [input: ApproveInput];
  reject: [input: ReviewNoteInput];
  requestChanges: [input: ReviewNoteInput];
}>();

const POINT_REASON_LABELS: Record<PointReason, string> = {
  quick_fix: '快速纠错 (+5~+10)',
  faq_guide: '问答 / 常规指南 (+15~+30)',
  event_entry: '竞赛与活动 (+15~+30)',
  page_revision: '词条修订 (+15~+30)',
  course_material: '课程资料 (+30~+50)',
  major_guide: '核心深度导学 (+60~+100)',
};

const session = useSession();
const uid = useId();
const reasonSelectId = `scs-decision-reason-${uid}`;
const pointsSelectId = `scs-decision-points-${uid}`;
const noteInputId = `scs-decision-note-${uid}`;
const internalNoteId = `scs-decision-internal-${uid}`;
const resolvedBodyId = `scs-decision-resolved-body-${uid}`;
const resolvedQuoteId = `scs-decision-resolved-quote-${uid}`;
const resolvedReplaceId = `scs-decision-resolved-replace-${uid}`;
const skipGitSyncId = `scs-decision-skip-sync-${uid}`;

const noteInputEl = ref<HTMLInputElement | null>(null);
const resolvedBodyEl = ref<HTMLTextAreaElement | null>(null);
const resolvedQuoteEl = ref<HTMLTextAreaElement | null>(null);

const selectedReason = ref<PointReason>('course_material');
const selectedPoints = ref<number>(30);
const noteToAuthor = ref('');
const internalNote = ref('');
const showInternalNote = ref(false);

const publicNamesMap = ref<Record<string, string>>({});
const publicNameErrors = ref<Record<string, string>>({});

const resolvedBodyText = ref('');
const markdownIssues = ref<ExplainedMarkdownIssue[]>([]);
const checkingMarkdown = ref(false);

const skipGitSync = ref(false);
const manualQuoteOpen = ref(false);
const resolvedQuoteText = ref('');
const resolvedReplacementText = ref('');

const validationError = ref('');
const noteInvalid = ref(false);

const pointOptions = computed(() => {
  if (props.submission.points.length > 0) {
    return props.submission.points;
  }
  const fallbackReason = props.submission.submission.type as PointReason;
  const tier = pointTiers[fallbackReason];
  return [
    {
      reason: fallbackReason,
      min: tier.min,
      max: tier.max,
      default: tier.default,
      mergedIntoLedgerId: null,
    },
  ];
});

const activePointOption = computed(() => {
  return (
    pointOptions.value.find((opt) => opt.reason === selectedReason.value) ?? pointOptions.value[0]!
  );
});

const scoreChoices = computed<Array<{ value: number; label: string }>>(() => {
  const opt = activePointOption.value;
  const min = Math.min(opt.min, opt.max);
  const max = Math.max(opt.min, opt.max);
  const def = Math.min(max, Math.max(min, opt.default));
  const list: Array<{ value: number; label: string }> = [];

  for (let val = min; val <= max; val += 1) {
    let suffix = '';
    if (opt.mergedIntoLedgerId !== null) {
      if (val === def && val === 0) suffix = '（合并计分默认）';
      else if (val === max && max > 0) suffix = '（合并剩余上限）';
    } else if (val === def) {
      suffix =
        opt.reason === 'course_material' || opt.reason === 'major_guide'
          ? '（高质量资料/修订）'
          : '（推荐评定档位）';
    } else if (val === min) {
      suffix = '（基础合格档）';
    } else if (val === max) {
      suffix = '（精品高档奖励）';
    }
    list.push({
      value: val,
      label: `+${val} 贡献值${suffix}`,
    });
  }
  return list;
});

const isDecidableStatus = computed(() => {
  const st = props.submission.submission.status;
  return st === 'submitted' || st === 'in_review';
});

const isSelfSubmission = computed(() => {
  const myHandle = session.user.value?.handle;
  return Boolean(myHandle && myHandle === props.submission.author.handle);
});

const isCourseMaterial = computed(() => props.submission.submission.type === 'course_material');
const isPageRevisionConflict = computed(
  () =>
    props.submission.submission.type === 'page_revision' &&
    props.submission.submission.baseState === 'conflict',
);
const isQuickFix = computed(() => props.submission.submission.type === 'quick_fix');

const quickFixNeedsResolution = computed(() => {
  if (!isQuickFix.value) return false;
  const payload = props.submission.submission.payload as Record<string, unknown>;
  const hasQuote = typeof payload.quote === 'string' && payload.quote.length > 0;
  const hasReplacement = typeof payload.replacement === 'string';
  const matchCount = props.submission.diff.kind === 'quote' ? props.submission.diff.matchCount : 1;
  return !hasQuote || !hasReplacement || matchCount !== 1;
});

const showQuickFixQuoteEditor = computed(
  () =>
    isQuickFix.value &&
    !skipGitSync.value &&
    (quickFixNeedsResolution.value || manualQuoteOpen.value),
);

function extensionOf(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx <= 0 || idx === fileName.length - 1) return '';
  return fileName.slice(idx).toLowerCase();
}

function fallbackKebabName(index: number): string {
  const payload = props.submission.submission.payload as Record<string, unknown>;
  const rawCourse =
    typeof payload.courseKey === 'string' && /^[a-z0-9-]+$/.test(payload.courseKey)
      ? payload.courseKey
      : 'course';
  return `${rawCourse}-material-${index + 1}`;
}

function initFormFromSubmission(): void {
  const firstOpt = pointOptions.value[0]!;
  selectedReason.value = firstOpt.reason;
  selectedPoints.value = Math.min(firstOpt.max, Math.max(firstOpt.min, firstOpt.default));

  noteToAuthor.value = '';
  internalNote.value = '';
  showInternalNote.value = false;
  validationError.value = '';
  noteInvalid.value = false;
  markdownIssues.value = [];

  // Pre-fill publicNames for course_material attachments
  const nextNames: Record<string, string> = {};
  props.submission.submission.attachments.forEach((att, idx) => {
    nextNames[att.id] = props.submission.publicNames[att.id] || fallbackKebabName(idx);
  });
  publicNamesMap.value = nextNames;
  publicNameErrors.value = {};

  // Pre-fill resolvedBody for page_revision conflict
  const res = props.submission.resolution;
  const payload = props.submission.submission.payload as Record<string, unknown>;
  if (res && 'resolvedBody' in res) {
    resolvedBodyText.value = res.resolvedBody;
  } else if (props.submission.diff.kind === 'markdown') {
    resolvedBodyText.value = props.submission.diff.after || props.submission.diff.current;
  } else if (typeof payload.proposedBody === 'string') {
    resolvedBodyText.value = payload.proposedBody;
  } else {
    resolvedBodyText.value = '';
  }

  // Pre-fill quick_fix resolution fields
  skipGitSync.value = false;
  manualQuoteOpen.value = false;
  if (res && 'resolvedQuote' in res) {
    resolvedQuoteText.value = res.resolvedQuote;
    resolvedReplacementText.value = res.resolvedReplacement;
  } else if (props.submission.diff.kind === 'quote') {
    resolvedQuoteText.value = props.submission.diff.before;
    resolvedReplacementText.value = props.submission.diff.after;
  } else {
    resolvedQuoteText.value = typeof payload.quote === 'string' ? payload.quote : '';
    resolvedReplacementText.value =
      typeof payload.replacement === 'string' ? payload.replacement : '';
  }
}

watch(
  () => `${props.submission.submission.id}:${props.submission.submission.currentRevisionNo}`,
  () => {
    initFormFromSubmission();
  },
  { immediate: true },
);

function handleReasonChange(event: Event): void {
  const nextReason = (event.target as HTMLSelectElement).value as PointReason;
  selectedReason.value = nextReason;
  const opt =
    pointOptions.value.find((item) => item.reason === nextReason) ?? pointOptions.value[0]!;
  selectedPoints.value = Math.min(opt.max, Math.max(opt.min, opt.default));
  validationError.value = '';
}

function handlePointsChange(event: Event): void {
  const num = Number((event.target as HTMLSelectElement).value);
  if (Number.isFinite(num)) {
    selectedPoints.value = num;
  }
  validationError.value = '';
}

function validateSinglePublicName(attachmentId: string): boolean {
  const val = (publicNamesMap.value[attachmentId] ?? '').trim();
  publicNamesMap.value[attachmentId] = val;
  const parsed = publicNameSchema.safeParse(val);
  if (!parsed.success) {
    publicNameErrors.value = {
      ...publicNameErrors.value,
      [attachmentId]: '请使用英文小写字母、数字与单个短横线（如 computer-os-material-1）',
    };
    return false;
  }
  if (publicNameErrors.value[attachmentId]) {
    const copy = { ...publicNameErrors.value };
    delete copy[attachmentId];
    publicNameErrors.value = copy;
  }
  return true;
}

function clearPublicNameError(attachmentId: string): void {
  if (publicNameErrors.value[attachmentId]) {
    const copy = { ...publicNameErrors.value };
    delete copy[attachmentId];
    publicNameErrors.value = copy;
  }
  validationError.value = '';
}

function fillConflictPreset(mode: 'proposed' | 'current' | 'combined'): void {
  if (props.submission.diff.kind !== 'markdown') return;
  if (mode === 'proposed') {
    resolvedBodyText.value = props.submission.diff.after;
  } else if (mode === 'current') {
    resolvedBodyText.value = props.submission.diff.current;
  } else {
    resolvedBodyText.value = `${props.submission.diff.current.trimEnd()}\n\n${props.submission.diff.after.trimStart()}`;
  }
  markdownIssues.value = [];
  validationError.value = '';
}

async function runConflictMarkdownCheck(): Promise<boolean> {
  if (!isPageRevisionConflict.value) return true;
  const body = resolvedBodyText.value.trim();
  if (!body) {
    validationError.value = '请填写合并冲突后的完整页面正文。';
    await nextTick();
    resolvedBodyEl.value?.focus();
    return false;
  }

  const baseline = props.submission.diff.kind === 'markdown' ? props.submission.diff.current : '';
  const pagePath = props.submission.submission.pagePath ?? '';
  checkingMarkdown.value = true;
  try {
    const issues = await validateCommunityMarkdownAsync(body, baseline, {
      eventPage: pagePath.startsWith('/events/'),
    });
    markdownIssues.value = issues;
    if (issues.length > 0) {
      validationError.value = `合并正文存在 ${issues.length} 处 Markdown 安全规范问题，请修正后再通过。`;
      await nextTick();
      resolvedBodyEl.value?.focus();
      return false;
    }
    return true;
  } finally {
    checkingMarkdown.value = false;
  }
}

async function handleApprove(): Promise<void> {
  if (
    props.pending ||
    checkingMarkdown.value ||
    !isDecidableStatus.value ||
    isSelfSubmission.value
  ) {
    return;
  }
  validationError.value = '';
  noteInvalid.value = false;

  const revisionNo = Math.max(1, props.submission.submission.currentRevisionNo || 1);
  const opt = activePointOption.value;
  const clampedPoints = Math.min(opt.max, Math.max(opt.min, Math.round(selectedPoints.value)));

  // 1. Validate course_material publicNames
  let publicNamesPayload: Record<string, string> | undefined;
  if (isCourseMaterial.value) {
    if (props.submission.submission.attachments.length === 0) {
      validationError.value = '该课程资料投稿缺少附件，无法直接通过审核。';
      return;
    }
    let allValid = true;
    const built: Record<string, string> = {};
    for (const att of props.submission.submission.attachments) {
      if (!validateSinglePublicName(att.id)) {
        allValid = false;
      } else {
        built[att.id] = publicNamesMap.value[att.id]!.trim();
      }
    }
    if (!allValid) {
      validationError.value = '请检查并填写所有附件的英文短横线公开文件名。';
      return;
    }
    publicNamesPayload = built;
  }

  // 2. Validate page_revision conflict resolvedBody + againstSha256
  let resolvedBodyPayload: string | undefined;
  let againstSha256Payload: string | undefined;
  if (isPageRevisionConflict.value) {
    if (props.submission.diff.kind !== 'markdown') {
      validationError.value = '缺少当前线上基准哈希，请刷新工单后再试。';
      return;
    }
    const mdOk = await runConflictMarkdownCheck();
    if (!mdOk) return;
    resolvedBodyPayload = resolvedBodyText.value;
    againstSha256Payload = props.submission.diff.currentSha256;
  }

  // 3. Validate quick_fix resolution or gitSync = false
  let gitSyncPayload: boolean | undefined;
  let resolvedQuotePayload: string | undefined;
  let resolvedReplacementPayload: string | undefined;
  if (isQuickFix.value) {
    if (skipGitSync.value) {
      gitSyncPayload = false;
    } else if (showQuickFixQuoteEditor.value) {
      if (resolvedQuoteText.value.length === 0) {
        validationError.value = '请填写需要在页面源文中唯一定位的原文片段。';
        await nextTick();
        resolvedQuoteEl.value?.focus();
        return;
      }
      if (resolvedQuoteText.value === resolvedReplacementText.value) {
        validationError.value = '改后内容与定位原文相同，请修改或勾选“已通过其他方式修复”。';
        await nextTick();
        resolvedQuoteEl.value?.focus();
        return;
      }
      resolvedQuotePayload = resolvedQuoteText.value;
      resolvedReplacementPayload = resolvedReplacementText.value;
    }
  }

  const trimmedNote = noteToAuthor.value.trim();
  const trimmedInternal = internalNote.value.trim();

  const candidate: ApproveInput = {
    revisionNo,
    points: clampedPoints,
    pointReason: opt.reason,
    ...(trimmedNote ? { noteToAuthor: trimmedNote } : {}),
    ...(trimmedInternal ? { internalNote: trimmedInternal } : {}),
    ...(gitSyncPayload !== undefined ? { gitSync: gitSyncPayload } : {}),
    ...(publicNamesPayload ? { publicNames: publicNamesPayload } : {}),
    ...(resolvedBodyPayload !== undefined && againstSha256Payload !== undefined
      ? { resolvedBody: resolvedBodyPayload, againstSha256: againstSha256Payload }
      : {}),
    ...(resolvedQuotePayload !== undefined && resolvedReplacementPayload !== undefined
      ? { resolvedQuote: resolvedQuotePayload, resolvedReplacement: resolvedReplacementPayload }
      : {}),
  };

  const parsed = approveRequestSchema.safeParse(candidate);
  if (!parsed.success) {
    validationError.value = parsed.error.issues[0]?.message ?? '审核参数未通过校验，请检查填写项。';
    return;
  }

  emit('approve', parsed.data);
}

async function handleNoteDecision(kind: 'requestChanges' | 'reject'): Promise<void> {
  if (props.pending || !isDecidableStatus.value || isSelfSubmission.value) {
    return;
  }
  validationError.value = '';

  const trimmedNote = noteToAuthor.value.trim();
  if (trimmedNote.length < 2) {
    noteInvalid.value = true;
    validationError.value =
      kind === 'requestChanges'
        ? '退回修改时请填写至少 2 个字的修改意见，方便投稿人补充完善。'
        : '直接驳回时请填写至少 2 个字的退回原因。';
    await nextTick();
    noteInputEl.value?.focus();
    return;
  }

  const revisionNo = Math.max(1, props.submission.submission.currentRevisionNo || 1);
  const trimmedInternal = internalNote.value.trim();
  const candidate: ReviewNoteInput = {
    revisionNo,
    noteToAuthor: trimmedNote,
    ...(trimmedInternal ? { internalNote: trimmedInternal } : {}),
  };

  const parsed = reviewNoteRequestSchema.safeParse(candidate);
  if (!parsed.success) {
    noteInvalid.value = true;
    validationError.value = parsed.error.issues[0]?.message ?? '请检查审核说明字数。';
    await nextTick();
    noteInputEl.value?.focus();
    return;
  }

  noteInvalid.value = false;
  if (kind === 'requestChanges') {
    emit('requestChanges', parsed.data);
  } else {
    emit('reject', parsed.data);
  }
}

function handleNoteInput(): void {
  if (noteInvalid.value && noteToAuthor.value.trim().length >= 2) {
    noteInvalid.value = false;
  }
  if (validationError.value) {
    validationError.value = '';
  }
}

function handleNoteKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void handleApprove();
  }
}
</script>

<template>
  <form class="scs-decision-form" novalidate @submit.prevent="handleApprove">
    <!-- B4.6a Anti-farming 7-day merge warning strip -->
    <div
      v-if="isDecidableStatus && activePointOption.mergedIntoLedgerId !== null"
      class="scs-decision-form__strip scs-decision-form__strip--warning"
      role="status"
    >
      <strong>防刷分合并计分规则（B4.6a）：</strong>
      <span class="scs-tabular">
        7 天内同页面已合并计分，本次最多可评 {{ activePointOption.max }} 分
      </span>
      <span class="scs-decision-form__strip-muted"> （过审后仍正常发布并记入本页共建者署名） </span>
    </div>

    <!-- Dynamic Panel 1: course_material publicNames kebab inputs -->
    <div
      v-if="isDecidableStatus && isCourseMaterial && submission.submission.attachments.length > 0"
      class="scs-decision-form__strip"
    >
      <div class="scs-decision-form__strip-head">
        <strong>公开对象存储英文文件名核定（必填）</strong>
        <span class="scs-decision-form__strip-muted">
          仅允许英文小写字母、数字与短横线（过审后生成规范 CDN 地址）
        </span>
      </div>

      <div class="scs-decision-form__public-names">
        <div
          v-for="att in submission.submission.attachments"
          :key="att.id"
          class="scs-decision-form__public-item"
        >
          <label :for="`public-name-${uid}-${att.id}`" class="scs-decision-form__public-label">
            原文件：<span>{{ att.fileName }}</span>
          </label>
          <div class="scs-decision-form__public-input-wrap">
            <input
              :id="`public-name-${uid}-${att.id}`"
              v-model="publicNamesMap[att.id]"
              type="text"
              class="scs-input scs-mono scs-decision-form__control-34"
              maxlength="80"
              pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              placeholder="如 computer-os-material-1"
              :aria-invalid="publicNameErrors[att.id] ? 'true' : undefined"
              @input="clearPublicNameError(att.id)"
              @blur="validateSinglePublicName(att.id)"
            />
            <span class="scs-decision-form__ext scs-mono">{{ extensionOf(att.fileName) }}</span>
          </div>
          <p v-if="publicNameErrors[att.id]" class="scs-decision-form__field-err">
            {{ publicNameErrors[att.id] }}
          </p>
        </div>
      </div>
    </div>

    <!-- Dynamic Panel 2: page_revision baseState === 'conflict' resolvedBody editor -->
    <div
      v-if="isDecidableStatus && isPageRevisionConflict"
      class="scs-decision-form__strip scs-decision-form__strip--conflict"
    >
      <div class="scs-decision-form__strip-head">
        <div>
          <strong>存在版本冲突：请编辑确认合并后的完整正文（resolvedBody）</strong>
          <span
            v-if="submission.diff.kind === 'markdown'"
            class="scs-mono scs-decision-form__strip-muted"
          >
            · 依据线上哈希 {{ submission.diff.currentSha256.slice(0, 12) }}…
          </span>
        </div>
        <div class="scs-decision-form__preset-btns">
          <button
            type="button"
            class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
            @click="fillConflictPreset('proposed')"
          >
            载入提交版
          </button>
          <button
            type="button"
            class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
            @click="fillConflictPreset('current')"
          >
            载入线上版
          </button>
          <button
            type="button"
            class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
            @click="fillConflictPreset('combined')"
          >
            拼接双版本
          </button>
        </div>
      </div>

      <label :for="resolvedBodyId" class="scs-visually-hidden">合并冲突后的页面正文</label>
      <textarea
        :id="resolvedBodyId"
        ref="resolvedBodyEl"
        v-model="resolvedBodyText"
        rows="6"
        class="scs-textarea scs-mono scs-decision-form__code-area"
        placeholder="在此编辑合并后的 Markdown 正文（不含 YAML Front Matter）"
        :aria-invalid="markdownIssues.length > 0 ? 'true' : undefined"
        @blur="runConflictMarkdownCheck"
      />

      <ul v-if="markdownIssues.length > 0" class="scs-decision-form__md-issues" role="list">
        <li v-for="(issue, idx) in markdownIssues" :key="`${issue.rule}-${idx}`">
          <span class="scs-mono">第 {{ issue.line }} 行</span>：{{ issue.message }}
          <code v-if="issue.excerpt" class="scs-mono">{{ issue.excerpt }}</code>
        </li>
      </ul>
    </div>

    <!-- Dynamic Panel 3: quick_fix options (gitSync = false & resolvedQuote / resolvedReplacement) -->
    <div v-if="isDecidableStatus && isQuickFix" class="scs-decision-form__strip">
      <div class="scs-decision-form__quickfix-top">
        <label :for="skipGitSyncId" class="scs-decision-form__checkbox-label">
          <input :id="skipGitSyncId" v-model="skipGitSync" type="checkbox" />
          <span>该问题已通过其他方式修复（仅发积分，不同步 Git：gitSync = false）</span>
        </label>

        <button
          v-if="!skipGitSync && !quickFixNeedsResolution"
          type="button"
          class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
          :aria-expanded="manualQuoteOpen"
          @click="manualQuoteOpen = !manualQuoteOpen"
        >
          {{ manualQuoteOpen ? '收起手动替换定位' : '手动调整定位原文 / 替换内容' }}
        </button>
      </div>

      <div v-if="showQuickFixQuoteEditor" class="scs-decision-form__quote-grid">
        <div class="scs-decision-form__quote-col">
          <label :for="resolvedQuoteId" class="scs-decision-form__public-label">
            定位原文（resolvedQuote，需在页面中唯一匹配） *
          </label>
          <textarea
            :id="resolvedQuoteId"
            ref="resolvedQuoteEl"
            v-model="resolvedQuoteText"
            rows="2"
            maxlength="500"
            class="scs-textarea scs-mono scs-decision-form__code-area"
            placeholder="输入目标页面中需要被替换的准确原文片段"
          />
        </div>
        <div class="scs-decision-form__quote-col">
          <label :for="resolvedReplaceId" class="scs-decision-form__public-label">
            替换为（resolvedReplacement） *
          </label>
          <textarea
            :id="resolvedReplaceId"
            v-model="resolvedReplacementText"
            rows="2"
            maxlength="500"
            class="scs-textarea scs-mono scs-decision-form__code-area"
            placeholder="输入修正后的文本（留空代表删除该段原文）"
          />
        </div>
      </div>
    </div>

    <!-- Optional reviewer-only internalNote strip -->
    <div v-if="isDecidableStatus && showInternalNote" class="scs-decision-form__strip">
      <label :for="internalNoteId" class="scs-decision-form__public-label">
        维护组内部备注（仅审核员可见，不展示给投稿人）
      </label>
      <input
        :id="internalNoteId"
        v-model="internalNote"
        type="text"
        maxlength="2000"
        class="scs-input scs-decision-form__control-34"
        placeholder="选填：记录核验依据或交接说明"
      />
    </div>

    <!-- Inline validation alert -->
    <div v-if="validationError" class="scs-decision-form__alert" role="alert">
      <span>{{ validationError }}</span>
    </div>

    <!-- Already decided state bar -->
    <div v-if="!isDecidableStatus" class="scs-admin-action-bar scs-decision-form__decided">
      <span class="scs-tag">
        当前状态：{{ SUBMISSION_STATUS_LABELS[submission.submission.status] }}
      </span>
      <span v-if="submission.submission.awardedPoints !== null" class="scs-tabular">
        已评定贡献值：<strong>+{{ submission.submission.awardedPoints }}</strong>
      </span>
      <span class="scs-decision-form__strip-muted">该工单已完成审核决议，无需重复操作。</span>
    </div>

    <!-- Bottom Fixed 68px Action Bar matching review-console-desktop-v01.jpg -->
    <div v-else class="scs-admin-action-bar">
      <div class="scs-decision-form__points-group">
        <label :for="pointsSelectId" class="scs-decision-form__bar-label">贡献值评定</label>

        <template v-if="pointOptions.length > 1">
          <label :for="reasonSelectId" class="scs-visually-hidden">选择贡献值评定档位</label>
          <select
            :id="reasonSelectId"
            name="pointReason"
            class="scs-select scs-decision-form__control-36 scs-decision-form__reason-select"
            :value="selectedReason"
            :disabled="pending || isSelfSubmission"
            @change="handleReasonChange"
          >
            <option v-for="opt in pointOptions" :key="opt.reason" :value="opt.reason">
              {{ POINT_REASON_LABELS[opt.reason] }}
            </option>
          </select>
        </template>

        <select
          :id="pointsSelectId"
          name="points"
          class="scs-select scs-decision-form__control-36 scs-decision-form__score-select scs-tabular"
          :value="selectedPoints"
          :disabled="pending || isSelfSubmission"
          @change="handlePointsChange"
        >
          <option v-for="choice in scoreChoices" :key="choice.value" :value="choice.value">
            {{ choice.label }}
          </option>
        </select>
      </div>

      <div class="scs-decision-form__note-group">
        <label :for="noteInputId" class="scs-visually-hidden">审核备注或退回原因</label>
        <input
          :id="noteInputId"
          ref="noteInputEl"
          v-model="noteToAuthor"
          name="noteToAuthor"
          type="text"
          maxlength="1000"
          class="scs-input scs-decision-form__control-36"
          :disabled="pending || isSelfSubmission"
          :aria-invalid="noteInvalid ? 'true' : undefined"
          placeholder="输入审核备注或退回原因（退回/待修改必填至少 2 字，如：排版清晰，感谢整理）"
          @input="handleNoteInput"
          @keydown="handleNoteKeydown"
        />
        <button
          type="button"
          class="scs-btn scs-btn--secondary scs-decision-form__control-36 scs-decision-form__internal-btn"
          :disabled="pending || isSelfSubmission"
          :aria-expanded="showInternalNote"
          @click="showInternalNote = !showInternalNote"
        >
          {{ showInternalNote ? '收起内注' : '内注' }}
        </button>
      </div>

      <div class="scs-decision-form__actions">
        <span v-if="isSelfSubmission" class="scs-tag scs-tag--warning"> 本人投稿不可自审 </span>
        <template v-else>
          <AsyncButton
            type="button"
            kind="danger"
            class="scs-decision-form__control-36"
            :pending="pending"
            @click="handleNoteDecision('requestChanges')"
          >
            退回修改
          </AsyncButton>

          <AsyncButton
            type="button"
            kind="danger"
            class="scs-decision-form__control-36 scs-decision-form__reject-btn"
            :pending="pending"
            @click="handleNoteDecision('reject')"
          >
            直接驳回
          </AsyncButton>

          <AsyncButton
            type="submit"
            kind="success"
            class="scs-decision-form__control-36 scs-decision-form__approve-btn"
            :pending="pending || checkingMarkdown"
          >
            {{
              isQuickFix && skipGitSync
                ? '审核通过（仅发积分 · 不同步 Git）'
                : '审核通过（秒级更新检索 & 自动同步 Git）'
            }}
          </AsyncButton>
        </template>
      </div>
    </div>
  </form>
</template>

<style>
.scs-decision-form {
  margin-top: auto;
  position: sticky;
  bottom: 0;
  z-index: 8;
  background: var(--scs-bg-page);
  border-radius: 0px !important;
}

.scs-decision-form__strip {
  padding: 10px 16px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
  border-radius: 0px !important;
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-decision-form__strip--warning {
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  background: var(--scs-warning-bg);
  border-top-color: var(--scs-warning-border);
  color: var(--scs-warning-text);
}

.scs-decision-form__strip--conflict {
  background: color-mix(in srgb, var(--scs-warning-bg) 55%, var(--scs-bg-page));
  border-top-color: var(--scs-warning-border);
}

.scs-decision-form__strip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-decision-form__strip-muted {
  color: var(--scs-text-secondary);
  font-weight: 400;
}

.scs-decision-form__public-names {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 8px 12px;
}

.scs-decision-form__public-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-decision-form__public-label {
  font-size: 12px;
  font-weight: 560;
  color: var(--scs-text-secondary);
}

.scs-decision-form__public-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}

.scs-decision-form__ext {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  white-space: nowrap;
}

.scs-decision-form__field-err {
  margin: 0 !important;
  color: var(--scs-danger-text);
  font-size: 12px;
}

.scs-decision-form__preset-btns {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-admin-console .scs-decision-form__mini-btn {
  min-height: 26px !important;
  padding: 2px 8px !important;
  font-size: 12px !important;
}

.scs-decision-form__code-area {
  min-height: 68px;
  font-size: 12.5px;
  line-height: 1.55;
}

.scs-decision-form__md-issues {
  list-style: none !important;
  margin: 0 !important;
  padding: 8px 10px !important;
  border: 1px solid var(--scs-danger-border);
  border-radius: 2px !important;
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  display: grid;
  gap: 4px;
}

.scs-decision-form__quickfix-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-decision-form__checkbox-label {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--scs-text-primary);
  cursor: pointer;
}

.scs-decision-form__checkbox-label input[type='checkbox'] {
  width: 15px;
  height: 15px;
  margin: 0;
}

.scs-decision-form__quote-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.scs-decision-form__quote-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-decision-form__alert {
  padding: 7px 16px;
  border-top: 1px solid var(--scs-danger-border);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 12.5px;
  font-weight: 550;
}

.scs-admin-console .scs-admin-action-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-height: 68px;
  padding: 12px 16px;
  background: var(--scs-bg-page);
  border-top: 1px solid var(--scs-line);
  border-radius: 0px !important;
}

.scs-decision-form__decided {
  gap: 12px;
  font-size: 13px;
}

.scs-decision-form__points-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}

.scs-decision-form__bar-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--scs-text-primary);
  white-space: nowrap;
}

.scs-admin-console .scs-decision-form__control-34 {
  min-height: 34px !important;
  height: 34px;
  padding: 4px 10px !important;
  font-size: 12.5px !important;
}

.scs-admin-console .scs-decision-form__control-36 {
  min-height: 36px !important;
  height: 36px;
  padding: 5px 12px !important;
  font-size: 13px !important;
  border-radius: 2px !important;
}

.scs-decision-form__reason-select {
  width: auto;
  min-width: 158px;
}

.scs-decision-form__score-select {
  width: auto;
  min-width: 215px;
  font-weight: 560;
}

.scs-decision-form__note-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 240px;
  min-width: 0;
}

.scs-decision-form__internal-btn {
  flex: none;
  padding-inline: 9px !important;
}

.scs-decision-form__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}

.scs-decision-form__approve-btn {
  font-weight: 600;
}

@media (max-width: 900px) {
  .scs-decision-form {
    position: static;
  }
}

@media (max-width: 760px) {
  .scs-decision-form__quote-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-admin-console .scs-decision-form__control-34,
  .scs-admin-console .scs-decision-form__control-36 {
    min-height: 42px !important;
    height: auto;
    font-size: 16px !important;
  }

  .scs-decision-form__points-group,
  .scs-decision-form__note-group,
  .scs-decision-form__actions {
    width: 100%;
  }

  .scs-decision-form__reason-select,
  .scs-decision-form__score-select {
    flex: 1 1 160px;
    min-width: 0;
  }

  .scs-decision-form__actions .scs-btn {
    flex: 1 1 auto;
  }
}
</style>
