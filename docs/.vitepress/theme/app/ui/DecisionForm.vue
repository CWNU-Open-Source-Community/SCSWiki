<script lang="ts">
export type ReviewDrawerAction =
  | 'internalNote'
  | 'requestChanges'
  | 'reject'
  | 'approve'
  | 'supersede';

export type QuickReasonPreset = {
  id: string;
  label: string;
  text: string;
};

export const REQUEST_CHANGES_QUICK_REASONS: readonly QuickReasonPreset[] = [
  {
    id: 'copyright',
    label: '版权 / 肖像权',
    text: '- 版权与肖像权核对：请补充原创或授权来源说明，并移除未授权材料或涉及他人肖像权的内容。',
  },
  {
    id: 'privacy',
    label: '隐私边界',
    text: '- 隐私边界核对：请移除手机号、学号、真实个人联系方式、群号或校内内部系统链接。',
  },
  {
    id: 'links',
    label: '死链 / 外链',
    text: '- 来源与外链核对：请补充可靠公开来源链接，并修正无法访问或已失效的外部链接。',
  },
  {
    id: 'format',
    label: '格式 / 目录问题',
    text: '- 格式与目录核对：请检查 Markdown 排版层级、标题规范或所选课程与栏目分类。',
  },
  {
    id: 'facts',
    label: '内容待核实',
    text: '- 事实与时效核对：请补充关键时间节点或核实与学院、学校最新公开通知不一致的表述。',
  },
];

export const REJECT_QUICK_REASONS: readonly QuickReasonPreset[] = [
  {
    id: 'copyright',
    label: '版权 / 肖像权',
    text: '- 版权与肖像权问题：该内容包含未授权版权材料或肖像权风险，无法收录。',
  },
  {
    id: 'privacy',
    label: '隐私边界',
    text: '- 隐私与合规边界：内容涉及个人隐私信息、群号或校内受限内部链接，不符合公开收录规范。',
  },
  {
    id: 'links',
    label: '死链 / 外链',
    text: '- 来源与链接无效：缺少可靠公开来源依据，或核心参考链接均已失效无法核验。',
  },
  {
    id: 'format',
    label: '格式 / 目录问题',
    text: '- 格式与目录不符：投稿内容与当前栏目定位或收录要求差异较大，建议整理后按对应分类重新投稿。',
  },
  {
    id: 'duplicate',
    label: '内容重复',
    text: '- 内容重复：知识库已存在相同或更完整的资料与说明，本次暂不重复收录。',
  },
];
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';
import {
  approveRequestSchema,
  publicNameSchema,
  reviewCommentRequestSchema,
  reviewNoteRequestSchema,
  supersedeSubmissionRequestSchema,
  type AdminSubmissionDetail,
  type ApproveInput,
  type ReviewNoteInput,
  type SupersedeSubmissionInput,
} from '@scswiki/shared/contracts/admin';
import { uuidSchema } from '@scswiki/shared/contracts/common';
import { pointTiers, type PointReason } from '@scswiki/shared/points';
import {
  validateCommunityMarkdownAsync,
  type ExplainedMarkdownIssue,
} from '../../api/markdown-check';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import { formatTicketCode, SUBMISSION_STATUS_LABELS } from './ReviewShell.vue';

const activeAction = defineModel<ReviewDrawerAction | null>('activeAction', { default: null });
const internalComment = defineModel<string>('internalComment', { default: '' });

const props = withDefaults(
  defineProps<{
    submission: AdminSubmissionDetail;
    pending: boolean;
    commentPending?: boolean;
    commentCooldown?: number;
    submitError?: string;
  }>(),
  {
    commentPending: false,
    commentCooldown: 0,
    submitError: '',
  },
);

const emit = defineEmits<{
  approve: [input: ApproveInput];
  reject: [input: ReviewNoteInput];
  requestChanges: [input: ReviewNoteInput];
  supersede: [input: SupersedeSubmissionInput];
  addComment: [internalNote: string];
  clearError: [];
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
const drawerId = `scs-review-drawer-${uid}`;
const drawerTitleId = `scs-review-drawer-title-${uid}`;
const drawerErrorId = `scs-review-drawer-error-${uid}`;
const reasonSelectId = `scs-decision-reason-${uid}`;
const pointsSelectId = `scs-decision-points-${uid}`;
const approveNoteId = `scs-decision-approve-note-${uid}`;
const approveNoteHelpId = `scs-decision-approve-help-${uid}`;
const negativeNoteId = `scs-decision-negative-note-${uid}`;
const negativeNoteHelpId = `scs-decision-negative-help-${uid}`;
const internalNoteId = `scs-decision-internal-note-${uid}`;
const internalNoteHelpId = `scs-decision-internal-help-${uid}`;
const resolvedBodyId = `scs-decision-resolved-body-${uid}`;
const resolvedQuoteId = `scs-decision-resolved-quote-${uid}`;
const resolvedReplaceId = `scs-decision-resolved-replace-${uid}`;
const skipGitSyncId = `scs-decision-skip-sync-${uid}`;
const supersedeTargetId = `scs-decision-supersede-target-${uid}`;
const supersedeTargetHelpId = `scs-decision-supersede-target-help-${uid}`;
const supersedeInternalId = `scs-decision-supersede-internal-${uid}`;
const supersedeAuthorNoteId = `scs-decision-supersede-author-${uid}`;

const drawerEl = ref<HTMLDialogElement | null>(null);
const pointsSelectEl = ref<HTMLSelectElement | null>(null);
const approveNoteEl = ref<HTMLTextAreaElement | null>(null);
const negativeNoteEl = ref<HTMLTextAreaElement | null>(null);
const internalNoteEl = ref<HTMLTextAreaElement | null>(null);
const resolvedBodyEl = ref<HTMLTextAreaElement | null>(null);
const resolvedQuoteEl = ref<HTMLTextAreaElement | null>(null);
const supersedeTargetEl = ref<HTMLInputElement | null>(null);
const publicNameInputEls = ref<Record<string, HTMLInputElement | null>>({});

let lastTriggerEl: HTMLElement | null = null;
let keydownBound = false;

const selectedReason = ref<PointReason>('course_material');
const selectedPoints = ref<number>(30);
const approveNote = ref('');
const requestChangesNote = ref('');
const rejectNote = ref('');
const supersededByIdText = ref('');
const supersedeInternalNote = ref('');
const supersedeAuthorNote = ref('');
const supersedeIdInvalid = ref(false);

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
const internalNoteInvalid = ref(false);

const isBusy = computed(() => props.pending || props.commentPending || checkingMarkdown.value);
const ticketCode = computed(() => formatTicketCode(props.submission.submission.id));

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

const canDecide = computed(() => isDecidableStatus.value && !isSelfSubmission.value);
const canSupersede = computed(
  () => props.submission.submission.status === 'changes_requested' && !isSelfSubmission.value,
);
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

const activeNegativeNote = computed({
  get: () => (activeAction.value === 'reject' ? rejectNote.value : requestChangesNote.value),
  set: (value: string) => {
    if (activeAction.value === 'reject') {
      rejectNote.value = value;
    } else {
      requestChangesNote.value = value;
    }
  },
});

const quickReasonPresets = computed(() =>
  activeAction.value === 'reject' ? REJECT_QUICK_REASONS : REQUEST_CHANGES_QUICK_REASONS,
);

const drawerMeta = computed(() => {
  switch (activeAction.value) {
    case 'approve':
      return {
        eyebrow: '发给投稿人 · 通过并评定',
        eyebrowClass: 'scs-tag--success',
        title: '审核通过并评定贡献值',
        footerHint:
          isQuickFix.value && skipGitSync.value
            ? '确认后仅发放贡献值，不创建 Git 同步任务。'
            : '确认后知识库检索将秒级生效，并自动进入 Git 同步队列。',
      };
    case 'requestChanges':
      return {
        eyebrow: '发给投稿人 · 公开审核意见',
        eyebrowClass: 'scs-tag--warning',
        title: '退回修改',
        footerHint: '提交后工单状态变为「待修改」，投稿人可按意见修订重提。',
      };
    case 'reject':
      return {
        eyebrow: '发给投稿人 · 公开驳回原因',
        eyebrowClass: 'scs-tag--danger',
        title: '直接驳回',
        footerHint: '提交后工单状态变为「未通过」并结束审核流程。',
      };
    case 'internalNote':
      return {
        eyebrow: '仅维护组可见 · 与公开意见隔离',
        eyebrowClass: 'scs-tag--indigo',
        title: '维护组内部备注',
        footerHint: '仅记录在本工单内部审核历史中，不会展示或发送给投稿人。',
      };
    case 'supersede':
      return {
        eyebrow: '工单归并治理 · 零扣分关闭',
        eyebrowClass: 'scs-tag--warning',
        title: '标记已由新单替代并关闭',
        footerHint:
          '确认后该退回工单将转为「已撤回」状态结束挂起，不扣减贡献值，并记入审核审计日志。',
      };
    default:
      return {
        eyebrow: '',
        eyebrowClass: '',
        title: '',
        footerHint: '',
      };
  }
});

const displayedError = computed(() => validationError.value || props.submitError || '');

const negativeNoteDescribedBy = computed(() => {
  const ids = [negativeNoteHelpId];
  if (noteInvalid.value && displayedError.value) ids.push(drawerErrorId);
  return ids.join(' ');
});

const internalNoteDescribedBy = computed(() => {
  const ids = [internalNoteHelpId];
  if (internalNoteInvalid.value && displayedError.value) ids.push(drawerErrorId);
  return ids.join(' ');
});

const negativeNotePlaceholder = computed(() =>
  activeAction.value === 'reject'
    ? '请分点说明不予收录的具体原因（支持换行）：\n1. \n2. '
    : '请分点写出需要补充或修改的具体位置与建议（支持换行）：\n1. \n2. ',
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

function clearFeedbackErrors(): void {
  validationError.value = '';
  noteInvalid.value = false;
  internalNoteInvalid.value = false;
  supersedeIdInvalid.value = false;
  if (props.submitError) {
    emit('clearError');
  }
}

function syncNativeDialog(shouldOpen: boolean): void {
  const el = drawerEl.value;
  if (!el) return;
  if (shouldOpen) {
    if (!el.open) {
      if (typeof el.show === 'function') {
        el.show();
      } else {
        el.setAttribute('open', '');
      }
    }
  } else if (el.open || el.hasAttribute('open')) {
    if (typeof el.close === 'function') {
      el.close();
    } else {
      el.removeAttribute('open');
    }
  }
}

function hasTopModalDialogOpen(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    return Boolean(document.querySelector('dialog:modal'));
  } catch {
    return false;
  }
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (!activeAction.value || isBusy.value) return;
  if (hasTopModalDialogOpen()) return;
  event.preventDefault();
  closeDrawer(true);
}

function updateEscapeBinding(shouldBind: boolean): void {
  if (typeof document === 'undefined') return;
  if (shouldBind && !keydownBound) {
    document.addEventListener('keydown', handleGlobalKeydown);
    keydownBound = true;
  } else if (!shouldBind && keydownBound) {
    document.removeEventListener('keydown', handleGlobalKeydown);
    keydownBound = false;
  }
}

async function focusPrimaryField(action: ReviewDrawerAction): Promise<void> {
  await nextTick();
  if (activeAction.value !== action) return;
  if (action === 'requestChanges' || action === 'reject') {
    negativeNoteEl.value?.focus();
    return;
  }
  if (action === 'internalNote') {
    internalNoteEl.value?.focus();
    return;
  }
  if (action === 'supersede') {
    supersedeTargetEl.value?.focus();
    return;
  }
  if (action === 'approve') {
    if (isCourseMaterial.value && props.submission.submission.attachments.length > 0) {
      const firstAtt = props.submission.submission.attachments[0]!;
      const el = publicNameInputEls.value[firstAtt.id];
      if (el) {
        el.focus();
        return;
      }
    }
    if (isPageRevisionConflict.value && resolvedBodyEl.value) {
      resolvedBodyEl.value.focus();
      return;
    }
    pointsSelectEl.value?.focus();
  }
}

function toggleAction(action: ReviewDrawerAction, event?: MouseEvent): void {
  if (isBusy.value) return;
  if (action === 'supersede' && !canSupersede.value) return;
  if (action !== 'internalNote' && action !== 'supersede' && !canDecide.value) return;

  const trigger =
    event?.currentTarget instanceof HTMLElement
      ? event.currentTarget
      : typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  if (activeAction.value === action) {
    closeDrawer(false);
    return;
  }

  if (trigger) {
    lastTriggerEl = trigger;
  }
  clearFeedbackErrors();
  activeAction.value = action;
}

function closeDrawer(restoreFocus = true): void {
  if (isBusy.value) return;
  clearFeedbackErrors();
  activeAction.value = null;
  if (restoreFocus && lastTriggerEl && lastTriggerEl.isConnected) {
    const target = lastTriggerEl;
    void nextTick(() => {
      target.focus();
    });
  }
}

function handleNativeDrawerClose(): void {
  if (!drawerEl.value?.open && activeAction.value !== null) {
    activeAction.value = null;
  }
}

function switchRejectToRequestChanges(): void {
  if (isBusy.value) return;
  if (!requestChangesNote.value.trim() && rejectNote.value.trim()) {
    requestChangesNote.value = rejectNote.value;
  }
  clearFeedbackErrors();
  activeAction.value = 'requestChanges';
}

function appendQuickReason(preset: QuickReasonPreset): void {
  const current = activeNegativeNote.value;
  const base = current.replace(/[ \t]+$/g, '').replace(/\n+$/g, '');
  const joined = base ? `${base}\n${preset.text}` : preset.text;
  if (joined.length <= 1000) {
    activeNegativeNote.value = joined;
  } else if (!base) {
    activeNegativeNote.value = preset.text.slice(0, 1000);
  } else {
    const remaining = 1000 - base.length - 1;
    if (remaining > 0) {
      activeNegativeNote.value = `${base}\n${preset.text.slice(0, remaining)}`;
    }
  }

  if (activeNegativeNote.value.trim().length >= 2) {
    noteInvalid.value = false;
  }
  validationError.value = '';
  if (props.submitError) emit('clearError');

  void nextTick(() => {
    const el = negativeNoteEl.value;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange?.(end, end);
  });
}

function initFormFromSubmission(): void {
  const firstOpt = pointOptions.value[0]!;
  selectedReason.value = firstOpt.reason;
  selectedPoints.value = Math.min(firstOpt.max, Math.max(firstOpt.min, firstOpt.default));

  approveNote.value = '';
  requestChangesNote.value = '';
  rejectNote.value = '';
  supersededByIdText.value = '';
  supersedeInternalNote.value = '';
  supersedeAuthorNote.value = '';
  validationError.value = '';
  noteInvalid.value = false;
  internalNoteInvalid.value = false;
  supersedeIdInvalid.value = false;
  markdownIssues.value = [];
  activeAction.value = null;

  // Pre-fill publicNames for course_material attachments
  const nextNames: Record<string, string> = {};
  props.submission.submission.attachments.forEach((att, idx) => {
    nextNames[att.id] = props.submission.publicNames[att.id] || fallbackKebabName(idx);
  });
  publicNamesMap.value = nextNames;
  publicNameErrors.value = {};
  publicNameInputEls.value = {};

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

watch(
  activeAction,
  (nextAction) => {
    const isOpen = nextAction !== null;
    updateEscapeBinding(isOpen);
    syncNativeDialog(isOpen);
    if (nextAction) {
      void focusPrimaryField(nextAction);
    }
  },
  { immediate: true, flush: 'post' },
);

onBeforeUnmount(() => {
  updateEscapeBinding(false);
});

function handleReasonChange(event: Event): void {
  const nextReason = (event.target as HTMLSelectElement).value as PointReason;
  selectedReason.value = nextReason;
  const opt =
    pointOptions.value.find((item) => item.reason === nextReason) ?? pointOptions.value[0]!;
  selectedPoints.value = Math.min(opt.max, Math.max(opt.min, opt.default));
  validationError.value = '';
  if (props.submitError) emit('clearError');
}

function handlePointsChange(event: Event): void {
  const num = Number((event.target as HTMLSelectElement).value);
  if (Number.isFinite(num)) {
    selectedPoints.value = num;
  }
  validationError.value = '';
  if (props.submitError) emit('clearError');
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
  if (props.submitError) emit('clearError');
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
  if (props.submitError) emit('clearError');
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
    let firstInvalidId: string | null = null;
    const built: Record<string, string> = {};
    for (const att of props.submission.submission.attachments) {
      if (!validateSinglePublicName(att.id)) {
        if (!firstInvalidId) firstInvalidId = att.id;
      } else {
        built[att.id] = publicNamesMap.value[att.id]!.trim();
      }
    }
    if (firstInvalidId) {
      validationError.value = '请检查并填写所有附件的英文短横线公开文件名。';
      await nextTick();
      publicNameInputEls.value[firstInvalidId]?.focus();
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

  const trimmedNote = approveNote.value.trim();

  const candidate: ApproveInput = {
    revisionNo,
    points: clampedPoints,
    pointReason: opt.reason,
    ...(trimmedNote ? { noteToAuthor: trimmedNote } : {}),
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

  const rawText = kind === 'reject' ? rejectNote.value : requestChangesNote.value;
  const trimmedNote = rawText.trim();
  if (trimmedNote.length < 2) {
    noteInvalid.value = true;
    validationError.value =
      kind === 'requestChanges'
        ? '退回修改时请填写至少 2 个字的修改意见，方便投稿人补充完善。'
        : '直接驳回时请填写至少 2 个字的退回原因。';
    await nextTick();
    negativeNoteEl.value?.focus();
    return;
  }

  const revisionNo = Math.max(1, props.submission.submission.currentRevisionNo || 1);
  const candidate: ReviewNoteInput = {
    revisionNo,
    noteToAuthor: trimmedNote,
  };

  const parsed = reviewNoteRequestSchema.safeParse(candidate);
  if (!parsed.success) {
    noteInvalid.value = true;
    validationError.value = parsed.error.issues[0]?.message ?? '请检查审核说明字数。';
    await nextTick();
    negativeNoteEl.value?.focus();
    return;
  }

  noteInvalid.value = false;
  if (kind === 'requestChanges') {
    emit('requestChanges', parsed.data);
  } else {
    emit('reject', parsed.data);
  }
}

async function handleInternalNoteSubmit(): Promise<void> {
  if (props.commentPending) return;
  validationError.value = '';

  const trimmed = internalComment.value.trim();
  if (!trimmed) {
    internalNoteInvalid.value = true;
    validationError.value = '请先输入内部审核备注内容。';
    await nextTick();
    internalNoteEl.value?.focus();
    return;
  }

  const revisionNo = Math.max(1, props.submission.submission.currentRevisionNo || 1);
  const parsed = reviewCommentRequestSchema.safeParse({
    revisionNo,
    internalNote: trimmed,
  });
  if (!parsed.success) {
    internalNoteInvalid.value = true;
    validationError.value =
      parsed.error.issues[0]?.message ?? '请检查内部备注字数（最多 2000 字）。';
    await nextTick();
    internalNoteEl.value?.focus();
    return;
  }

  internalNoteInvalid.value = false;
  emit('addComment', parsed.data.internalNote);
}

async function handleSupersedeSubmit(): Promise<void> {
  if (props.pending || !canSupersede.value) return;
  validationError.value = '';
  supersedeIdInvalid.value = false;
  noteInvalid.value = false;

  const trimmedTargetId = supersededByIdText.value.trim();
  if (trimmedTargetId) {
    if (!uuidSchema.safeParse(trimmedTargetId).success) {
      supersedeIdInvalid.value = true;
      validationError.value =
        '替代新工单 ID 请填写完整 UUID（如 8fa0472e-...），若仅知短编号可留空并在下方备注中说明。';
      await nextTick();
      supersedeTargetEl.value?.focus();
      return;
    }
    if (trimmedTargetId.toLowerCase() === props.submission.submission.id.toLowerCase()) {
      supersedeIdInvalid.value = true;
      validationError.value = '替代新工单不能是当前退回工单本身。';
      await nextTick();
      supersedeTargetEl.value?.focus();
      return;
    }
  }

  const trimmedAuthorNote = supersedeAuthorNote.value.trim();
  if (trimmedAuthorNote.length === 1) {
    noteInvalid.value = true;
    validationError.value = '致投稿人说明若填写需至少 2 个字，或留空不填。';
    return;
  }

  const trimmedInternal = supersedeInternalNote.value.trim();
  const candidate: SupersedeSubmissionInput = {
    ...(trimmedTargetId ? { supersededBySubmissionId: trimmedTargetId } : {}),
    ...(trimmedAuthorNote ? { noteToAuthor: trimmedAuthorNote } : {}),
    ...(trimmedInternal ? { internalNote: trimmedInternal } : {}),
  };

  const parsed = supersedeSubmissionRequestSchema.safeParse(candidate);
  if (!parsed.success) {
    validationError.value = parsed.error.issues[0]?.message ?? '请检查填写的归并说明。';
    return;
  }

  emit('supersede', parsed.data);
}

async function handleDrawerSubmit(): Promise<void> {
  if (activeAction.value === 'approve') {
    await handleApprove();
  } else if (activeAction.value === 'requestChanges') {
    await handleNoteDecision('requestChanges');
  } else if (activeAction.value === 'reject') {
    await handleNoteDecision('reject');
  } else if (activeAction.value === 'supersede') {
    await handleSupersedeSubmit();
  } else if (activeAction.value === 'internalNote') {
    await handleInternalNoteSubmit();
  }
}

function handlePublicNoteInput(): void {
  if (noteInvalid.value && activeNegativeNote.value.trim().length >= 2) {
    noteInvalid.value = false;
  }
  if (validationError.value) {
    validationError.value = '';
  }
  if (props.submitError) {
    emit('clearError');
  }
}

function handleInternalNoteInput(): void {
  if (internalNoteInvalid.value && internalComment.value.trim().length >= 1) {
    internalNoteInvalid.value = false;
  }
  if (validationError.value) {
    validationError.value = '';
  }
  if (props.submitError) {
    emit('clearError');
  }
}

function handleDrawerTextareaKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void handleDrawerSubmit();
  }
}
</script>

<template>
  <div class="scs-decision-form">
    <!-- Slim Sticky Bottom Action Bar: clean action triggers only -->
    <div v-if="!isDecidableStatus" class="scs-admin-action-bar scs-decision-form__decided">
      <div class="scs-decision-form__bar-meta">
        <span class="scs-tag">
          当前状态：{{ SUBMISSION_STATUS_LABELS[submission.submission.status] }}
        </span>
        <span v-if="submission.submission.awardedPoints !== null" class="scs-tabular">
          已评定贡献值：<strong>+{{ submission.submission.awardedPoints }}</strong>
        </span>
        <span class="scs-decision-form__strip-muted">
          {{
            submission.submission.status === 'changes_requested'
              ? '该工单已退回等待投稿人修改重交，可随时补充维护组内部核验备注。'
              : '该工单已完成审核决议，无需重复操作。'
          }}
        </span>
      </div>

      <div class="scs-decision-form__actions">
        <button
          type="button"
          class="scs-btn scs-btn--secondary scs-decision-form__control-36 scs-decision-form__trigger-internal"
          :class="{ 'is-active': activeAction === 'internalNote' }"
          :aria-expanded="activeAction === 'internalNote' ? 'true' : 'false'"
          :aria-controls="drawerId"
          :disabled="isBusy"
          @click="toggleAction('internalNote', $event)"
        >
          内部备注
        </button>

        <button
          v-if="canSupersede"
          type="button"
          class="scs-btn scs-btn--secondary scs-decision-form__control-36 scs-decision-form__trigger-supersede"
          :class="{ 'is-active': activeAction === 'supersede' }"
          :aria-expanded="activeAction === 'supersede' ? 'true' : 'false'"
          :aria-controls="drawerId"
          :disabled="isBusy"
          @click="toggleAction('supersede', $event)"
        >
          标记已由新单替代并关闭
        </button>
      </div>
    </div>

    <div v-else class="scs-admin-action-bar scs-decision-form__bar">
      <div class="scs-decision-form__bar-meta">
        <span v-if="isSelfSubmission" class="scs-tag scs-tag--warning">本人投稿不可自审</span>
        <template v-else>
          <span v-if="isPageRevisionConflict" class="scs-tag scs-tag--warning"> 存在版本冲突 </span>
          <span v-if="isQuickFix && quickFixNeedsResolution" class="scs-tag scs-tag--warning">
            需确认替换片段
          </span>
          <span
            v-if="activePointOption.mergedIntoLedgerId !== null"
            class="scs-tag scs-tag--warning scs-tabular"
          >
            7 天合并计分 · 上限 +{{ activePointOption.max }}
          </span>
          <span
            v-if="isCourseMaterial && submission.submission.attachments.length > 0"
            class="scs-tag scs-tabular"
          >
            待核定 {{ submission.submission.attachments.length }} 份附件名
          </span>
          <span class="scs-decision-form__bar-hint">
            选择动作打开右侧独立评定抽屉，可边看差异边填写意见
          </span>
        </template>
      </div>

      <div class="scs-decision-form__actions">
        <button
          type="button"
          class="scs-btn scs-btn--secondary scs-decision-form__control-36 scs-decision-form__trigger-internal"
          :class="{ 'is-active': activeAction === 'internalNote' }"
          :aria-expanded="activeAction === 'internalNote' ? 'true' : 'false'"
          :aria-controls="drawerId"
          :disabled="isBusy"
          @click="toggleAction('internalNote', $event)"
        >
          内部备注
        </button>

        <template v-if="!isSelfSubmission">
          <button
            type="button"
            class="scs-btn scs-btn--danger scs-decision-form__control-36 scs-decision-form__trigger-changes"
            :class="{ 'is-active': activeAction === 'requestChanges' }"
            :aria-expanded="activeAction === 'requestChanges' ? 'true' : 'false'"
            :aria-controls="drawerId"
            :disabled="isBusy"
            @click="toggleAction('requestChanges', $event)"
          >
            退回修改
          </button>

          <button
            type="button"
            class="scs-btn scs-btn--danger scs-decision-form__control-36 scs-decision-form__trigger-reject"
            :class="{ 'is-active': activeAction === 'reject' }"
            :aria-expanded="activeAction === 'reject' ? 'true' : 'false'"
            :aria-controls="drawerId"
            :disabled="isBusy"
            @click="toggleAction('reject', $event)"
          >
            直接驳回
          </button>

          <button
            type="button"
            class="scs-btn scs-btn--success scs-decision-form__control-36 scs-decision-form__trigger-approve"
            :class="{ 'is-active': activeAction === 'approve' }"
            :aria-expanded="activeAction === 'approve' ? 'true' : 'false'"
            :aria-controls="drawerId"
            :disabled="isBusy"
            @click="toggleAction('approve', $event)"
          >
            审核通过
          </button>
        </template>
      </div>
    </div>

    <!-- Mobile-only scrim backdrop (hidden on desktop so left pane remains 100% interactive) -->
    <div
      v-if="activeAction"
      class="scs-review-drawer-backdrop"
      aria-hidden="true"
      @click="closeDrawer(true)"
    />

    <!-- Non-blocking Side Drawer (Desktop) / Bottom Sheet (Mobile <= 760px) -->
    <dialog
      :id="drawerId"
      ref="drawerEl"
      class="scs-review-drawer"
      :class="activeAction ? `scs-review-drawer--${activeAction}` : ''"
      :aria-labelledby="drawerTitleId"
      @close="handleNativeDrawerClose"
    >
      <form
        v-if="activeAction"
        class="scs-review-drawer__form"
        novalidate
        @submit.prevent="handleDrawerSubmit"
      >
        <header class="scs-review-drawer__head">
          <div class="scs-review-drawer__head-main">
            <div class="scs-review-drawer__head-tags">
              <span class="scs-tag" :class="drawerMeta.eyebrowClass">
                {{ drawerMeta.eyebrow }}
              </span>
              <span class="scs-mono scs-review-drawer__code">{{ ticketCode }}</span>
            </div>
            <h2 :id="drawerTitleId" class="scs-review-drawer__title">
              {{ drawerMeta.title }}
            </h2>
          </div>

          <button
            type="button"
            class="scs-review-drawer__close"
            aria-label="收起审核评定抽屉"
            :disabled="isBusy"
            @click="closeDrawer(true)"
          >
            ×
          </button>
        </header>

        <div class="scs-review-drawer__body">
          <!-- ===============================================================
               Drawer Mode 1: Approve (publicNames, conflict/quickFix, points, optional multiline note)
               =============================================================== -->
          <template v-if="activeAction === 'approve'">
            <!-- B4.6a Anti-farming 7-day merge warning -->
            <div
              v-if="activePointOption.mergedIntoLedgerId !== null"
              class="scs-review-drawer__callout scs-review-drawer__callout--warning"
              role="status"
            >
              <strong>防刷分合并计分规则（B4.6a）：</strong>
              <span class="scs-tabular">
                7 天内同页面已合并计分，本次最多可评 {{ activePointOption.max }} 分。
              </span>
              <span>过审后仍正常发布并记入本页共建者署名。</span>
            </div>

            <!-- course_material publicNames -->
            <fieldset
              v-if="isCourseMaterial && submission.submission.attachments.length > 0"
              class="scs-review-drawer__fieldset"
            >
              <legend class="scs-review-drawer__legend">
                对象存储英文文件名核定
                <span class="scs-field-row__req" aria-hidden="true">*</span>
              </legend>
              <p class="scs-review-drawer__help">
                仅允许英文小写字母、数字与单个短横线（过审后生成规范公开 CDN 地址）。
              </p>

              <div class="scs-decision-form__public-names">
                <div
                  v-for="att in submission.submission.attachments"
                  :key="att.id"
                  class="scs-decision-form__public-item"
                >
                  <label
                    :for="`public-name-${uid}-${att.id}`"
                    class="scs-decision-form__public-label"
                  >
                    原文件：<span>{{ att.fileName }}</span>
                  </label>
                  <div class="scs-decision-form__public-input-wrap">
                    <input
                      :id="`public-name-${uid}-${att.id}`"
                      :ref="
                        (el) => {
                          publicNameInputEls[att.id] = el as HTMLInputElement | null;
                        }
                      "
                      v-model="publicNamesMap[att.id]"
                      type="text"
                      name="publicName"
                      required
                      class="scs-input scs-mono scs-decision-form__control-34"
                      maxlength="80"
                      pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                      placeholder="如 computer-os-material-1"
                      :aria-invalid="publicNameErrors[att.id] ? 'true' : undefined"
                      :aria-describedby="
                        publicNameErrors[att.id] ? `public-name-err-${uid}-${att.id}` : undefined
                      "
                      @input="clearPublicNameError(att.id)"
                      @blur="validateSinglePublicName(att.id)"
                    />
                    <span class="scs-decision-form__ext scs-mono">{{
                      extensionOf(att.fileName)
                    }}</span>
                  </div>
                  <p
                    v-if="publicNameErrors[att.id]"
                    :id="`public-name-err-${uid}-${att.id}`"
                    class="scs-decision-form__field-err"
                  >
                    {{ publicNameErrors[att.id] }}
                  </p>
                </div>
              </div>
            </fieldset>

            <!-- page_revision baseState === 'conflict' resolvedBody editor -->
            <div
              v-if="isPageRevisionConflict"
              class="scs-review-drawer__section scs-review-drawer__section--conflict"
            >
              <div class="scs-decision-form__strip-head">
                <label :for="resolvedBodyId" class="scs-review-drawer__label">
                  版本冲突合并正文（resolvedBody）
                  <span class="scs-field-row__req" aria-hidden="true">*</span>
                </label>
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

              <p
                v-if="submission.diff.kind === 'markdown'"
                class="scs-review-drawer__help scs-mono"
              >
                依据线上哈希 {{ submission.diff.currentSha256.slice(0, 12) }}…
              </p>

              <textarea
                :id="resolvedBodyId"
                ref="resolvedBodyEl"
                v-model="resolvedBodyText"
                name="resolvedBody"
                rows="6"
                required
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

            <!-- quick_fix gitSync / resolvedQuote options -->
            <div v-if="isQuickFix" class="scs-review-drawer__section">
              <div class="scs-decision-form__quickfix-top">
                <label :for="skipGitSyncId" class="scs-decision-form__checkbox-label">
                  <input :id="skipGitSyncId" v-model="skipGitSync" type="checkbox" />
                  <span>该问题已通过其他方式修复（仅发积分，不同步 Git）</span>
                </label>

                <button
                  v-if="!skipGitSync && !quickFixNeedsResolution"
                  type="button"
                  class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
                  :aria-expanded="manualQuoteOpen"
                  @click="manualQuoteOpen = !manualQuoteOpen"
                >
                  {{ manualQuoteOpen ? '收起手动定位' : '手动调整替换定位' }}
                </button>
              </div>

              <div v-if="showQuickFixQuoteEditor" class="scs-review-drawer__quote-stack">
                <div class="scs-decision-form__quote-col">
                  <label :for="resolvedQuoteId" class="scs-decision-form__public-label">
                    定位原文（resolvedQuote，需在页面中唯一匹配）
                    <span class="scs-field-row__req" aria-hidden="true">*</span>
                  </label>
                  <textarea
                    :id="resolvedQuoteId"
                    ref="resolvedQuoteEl"
                    v-model="resolvedQuoteText"
                    name="resolvedQuote"
                    rows="3"
                    maxlength="500"
                    class="scs-textarea scs-mono scs-decision-form__code-area"
                    placeholder="输入目标页面中需要被替换的准确原文片段"
                  />
                </div>
                <div class="scs-decision-form__quote-col">
                  <label :for="resolvedReplaceId" class="scs-decision-form__public-label">
                    替换为（resolvedReplacement）
                    <span class="scs-field-row__req" aria-hidden="true">*</span>
                  </label>
                  <textarea
                    :id="resolvedReplaceId"
                    v-model="resolvedReplacementText"
                    name="resolvedReplacement"
                    rows="3"
                    maxlength="500"
                    class="scs-textarea scs-mono scs-decision-form__code-area"
                    placeholder="输入修正后的文本（留空代表删除该段原文）"
                  />
                </div>
              </div>
            </div>

            <!-- Contribution points rating -->
            <div class="scs-review-drawer__field">
              <div class="scs-review-drawer__field-head">
                <label :for="pointsSelectId" class="scs-review-drawer__label">
                  贡献值评定
                  <span class="scs-field-row__req" aria-hidden="true">*</span>
                </label>
                <span class="scs-tag scs-tag--brand scs-tabular">
                  +{{ activePointOption.min }} ~ +{{ activePointOption.max }}
                </span>
              </div>

              <template v-if="pointOptions.length > 1">
                <label :for="reasonSelectId" class="scs-decision-form__public-label">
                  评定档位类型
                </label>
                <select
                  :id="reasonSelectId"
                  name="pointReason"
                  class="scs-select scs-decision-form__control-36 scs-review-drawer__select"
                  :value="selectedReason"
                  :disabled="pending"
                  @change="handleReasonChange"
                >
                  <option v-for="opt in pointOptions" :key="opt.reason" :value="opt.reason">
                    {{ POINT_REASON_LABELS[opt.reason] }}
                  </option>
                </select>
              </template>

              <select
                :id="pointsSelectId"
                ref="pointsSelectEl"
                name="points"
                class="scs-select scs-decision-form__control-36 scs-decision-form__score-select scs-review-drawer__select scs-tabular"
                :value="selectedPoints"
                :disabled="pending"
                @change="handlePointsChange"
              >
                <option v-for="choice in scoreChoices" :key="choice.value" :value="choice.value">
                  {{ choice.label }}
                </option>
              </select>
            </div>

            <!-- Optional multiline approval note -->
            <div class="scs-review-drawer__field">
              <div class="scs-review-drawer__field-head">
                <label :for="approveNoteId" class="scs-review-drawer__label">
                  通过备注（选填，投稿人可见）
                </label>
                <span class="scs-review-drawer__counter scs-tabular">
                  {{ approveNote.length }} / 1000
                </span>
              </div>
              <p :id="approveNoteHelpId" class="scs-review-drawer__help">
                支持换行说明（Enter 换行，Ctrl/Cmd + Enter 提交）；留空则使用默认通过提示。
              </p>
              <textarea
                :id="approveNoteId"
                ref="approveNoteEl"
                v-model="approveNote"
                name="noteToAuthor"
                rows="4"
                maxlength="1000"
                class="scs-textarea scs-review-drawer__textarea scs-review-drawer__textarea--compact"
                :aria-describedby="approveNoteHelpId"
                :disabled="pending"
                placeholder="例如：考点梳理清晰、格式规范，感谢共享！"
                @input="handlePublicNoteInput"
                @keydown="handleDrawerTextareaKeydown"
              />
            </div>
          </template>

          <!-- ===============================================================
               Drawer Mode 2 & 3: Request Changes / Reject (spacious multiline textarea + quick tags ONLY)
               =============================================================== -->
          <template v-else-if="activeAction === 'requestChanges' || activeAction === 'reject'">
            <div
              class="scs-review-drawer__callout"
              :class="
                activeAction === 'reject'
                  ? 'scs-review-drawer__callout--danger'
                  : 'scs-review-drawer__callout--warning'
              "
            >
              <p v-if="activeAction === 'requestChanges'" class="scs-review-drawer__callout-text">
                以下审核意见将直接展示给投稿人，投稿人修改后可在原工单重新提交；建议分点写明具体修改位置。
              </p>
              <div v-else class="scs-review-drawer__callout-stack">
                <p class="scs-review-drawer__callout-text">
                  直接驳回将终止本工单，投稿人无法在当前草稿上修改重提。若仅需补充完善，建议使用「退回修改」。
                </p>
                <button
                  type="button"
                  class="scs-review-drawer__switch-link"
                  :disabled="pending"
                  @click="switchRejectToRequestChanges"
                >
                  改为「退回修改」→
                </button>
              </div>
            </div>

            <div class="scs-review-drawer__chips-block">
              <span class="scs-review-drawer__chips-label">快捷理由标签（点击追加到下方意见）</span>
              <div class="scs-review-drawer__chips" role="group" aria-label="快捷退回理由">
                <button
                  v-for="preset in quickReasonPresets"
                  :key="preset.id"
                  type="button"
                  class="scs-btn scs-btn--secondary scs-review-drawer__chip"
                  :disabled="pending"
                  @click="appendQuickReason(preset)"
                >
                  + {{ preset.label }}
                </button>
              </div>
            </div>

            <div class="scs-review-drawer__field scs-review-drawer__field--grow">
              <div class="scs-review-drawer__field-head">
                <label :for="negativeNoteId" class="scs-review-drawer__label">
                  {{
                    activeAction === 'reject'
                      ? '驳回原因（发给投稿人）'
                      : '退回修改意见（发给投稿人）'
                  }}
                  <span class="scs-field-row__req" aria-hidden="true">*</span>
                </label>
                <span class="scs-review-drawer__counter scs-tabular">
                  {{ activeNegativeNote.length }} / 1000
                </span>
              </div>
              <p :id="negativeNoteHelpId" class="scs-review-drawer__help">
                至少 2 个字，支持换行分点（Enter 换行，Ctrl/Cmd + Enter
                提交），投稿人将看到完整分点内容。
              </p>
              <textarea
                :id="negativeNoteId"
                ref="negativeNoteEl"
                v-model="activeNegativeNote"
                name="noteToAuthor"
                rows="7"
                maxlength="1000"
                required
                class="scs-textarea scs-review-drawer__textarea"
                :disabled="pending"
                :aria-invalid="noteInvalid ? 'true' : undefined"
                :aria-describedby="negativeNoteDescribedBy"
                :placeholder="negativeNotePlaceholder"
                @input="handlePublicNoteInput"
                @keydown="handleDrawerTextareaKeydown"
              />
            </div>
          </template>

          <!-- ===============================================================
               Drawer Mode 4: Internal Note (strictly isolated from public noteToAuthor)
               =============================================================== -->
          <template v-else-if="activeAction === 'internalNote'">
            <div class="scs-review-drawer__callout scs-review-drawer__callout--info">
              <p class="scs-review-drawer__callout-text">
                维护组内部备注仅对维护者与管理员可见，<strong>不会发送或展示给投稿人</strong>，与退回/驳回/通过意见完全隔离。
              </p>
            </div>

            <div class="scs-review-drawer__field scs-review-drawer__field--grow">
              <div class="scs-review-drawer__field-head">
                <label :for="internalNoteId" class="scs-review-drawer__label">
                  内部核验备注
                  <span class="scs-field-row__req" aria-hidden="true">*</span>
                </label>
                <span class="scs-review-drawer__counter scs-tabular">
                  {{ internalComment.length }} / 2000
                </span>
              </div>
              <p :id="internalNoteHelpId" class="scs-review-drawer__help">
                可记录来源核验细节、版权核对过程或交接说明（Enter 换行，Ctrl/Cmd + Enter 保存）。
              </p>
              <textarea
                :id="internalNoteId"
                ref="internalNoteEl"
                v-model="internalComment"
                name="internalNote"
                rows="6"
                maxlength="2000"
                required
                class="scs-textarea scs-review-drawer__textarea"
                :disabled="commentPending"
                :aria-invalid="internalNoteInvalid ? 'true' : undefined"
                :aria-describedby="internalNoteDescribedBy"
                placeholder="例如：&#10;1. 已核对教务处原通知链接&#10;2. 附件中第 3 页图表清晰度待复查"
                @input="handleInternalNoteInput"
                @keydown="handleDrawerTextareaKeydown"
              />
            </div>
          </template>

          <!-- ===============================================================
               Drawer Mode 5: Supersede & Close (changes_requested replaced by new ticket)
               =============================================================== -->
          <template v-else-if="activeAction === 'supersede'">
            <div class="scs-review-drawer__callout scs-review-drawer__callout--warning">
              <p class="scs-review-drawer__callout-text">
                当投稿同学未在当前退回工单上重交、而是另行提交了新工单时，可将其标记替代并关闭。关闭后转为「已撤回」，<strong>不产生任何驳回记录或积分扣减</strong>。
              </p>
            </div>

            <div class="scs-review-drawer__field">
              <label :for="supersedeTargetId" class="scs-review-drawer__label">
                替代的新工单 UUID（选填）
              </label>
              <p :id="supersedeTargetHelpId" class="scs-review-drawer__help">
                可粘贴新工单完整 UUID 进行双向审计关联；若仅知短编号（如
                #SUB-XXXXXX），可留空并在下方备注说明。
              </p>
              <input
                :id="supersedeTargetId"
                ref="supersedeTargetEl"
                v-model="supersededByIdText"
                type="text"
                name="supersededBySubmissionId"
                class="scs-input scs-mono scs-decision-form__control-36"
                placeholder="选填：如 8fa0472e-..."
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
                :disabled="pending"
                :aria-invalid="supersedeIdInvalid ? 'true' : undefined"
                :aria-describedby="supersedeTargetHelpId"
                @input="clearFeedbackErrors"
              />
            </div>

            <div class="scs-review-drawer__field">
              <div class="scs-review-drawer__field-head">
                <label :for="supersedeInternalId" class="scs-review-drawer__label">
                  归并备注（仅维护组可见，选填）
                </label>
                <span class="scs-review-drawer__counter scs-tabular">
                  {{ supersedeInternalNote.length }} / 2000
                </span>
              </div>
              <textarea
                :id="supersedeInternalId"
                v-model="supersedeInternalNote"
                name="supersedeInternalNote"
                rows="3"
                maxlength="2000"
                class="scs-textarea scs-review-drawer__textarea scs-review-drawer__textarea--compact"
                :disabled="pending"
                placeholder="例如：投稿同学已通过 CLI 重新提交新工单并审核通过，关闭原退回旧单。"
                @input="clearFeedbackErrors"
                @keydown="handleDrawerTextareaKeydown"
              />
            </div>

            <div class="scs-review-drawer__field">
              <div class="scs-review-drawer__field-head">
                <label :for="supersedeAuthorNoteId" class="scs-review-drawer__label">
                  致投稿人说明（选填）
                </label>
                <span class="scs-review-drawer__counter scs-tabular">
                  {{ supersedeAuthorNote.length }} / 1000
                </span>
              </div>
              <textarea
                :id="supersedeAuthorNoteId"
                v-model="supersedeAuthorNote"
                name="supersedeNoteToAuthor"
                rows="3"
                maxlength="1000"
                class="scs-textarea scs-review-drawer__textarea scs-review-drawer__textarea--compact"
                :disabled="pending"
                placeholder="选填：如“你新提交的工单已收录，本旧单代为关闭归档”"
                @input="clearFeedbackErrors"
                @keydown="handleDrawerTextareaKeydown"
              />
            </div>
          </template>
        </div>

        <!-- Inline Validation / Submission Alert -->
        <div
          v-if="displayedError"
          :id="drawerErrorId"
          class="scs-review-drawer__alert"
          role="alert"
        >
          <span>{{ displayedError }}</span>
        </div>

        <footer class="scs-review-drawer__foot">
          <p class="scs-review-drawer__foot-hint">{{ drawerMeta.footerHint }}</p>
          <div class="scs-review-drawer__foot-actions">
            <button
              type="button"
              class="scs-btn scs-btn--secondary scs-decision-form__control-36 scs-review-drawer__cancel-btn"
              :disabled="isBusy"
              @click="closeDrawer(true)"
            >
              收起 (Esc)
            </button>

            <AsyncButton
              v-if="activeAction === 'approve'"
              type="submit"
              kind="success"
              class="scs-decision-form__control-36 scs-decision-form__approve-btn"
              :pending="pending || checkingMarkdown"
            >
              {{
                isQuickFix && skipGitSync
                  ? `确认通过（仅发 +${selectedPoints} 分）`
                  : `确认审核通过（+${selectedPoints} 分）`
              }}
            </AsyncButton>

            <AsyncButton
              v-else-if="activeAction === 'requestChanges'"
              type="submit"
              kind="danger"
              class="scs-decision-form__control-36 scs-decision-form__submit-changes"
              :pending="pending"
            >
              确认退回修改
            </AsyncButton>

            <AsyncButton
              v-else-if="activeAction === 'reject'"
              type="submit"
              kind="danger"
              class="scs-decision-form__control-36 scs-decision-form__reject-btn"
              :pending="pending"
            >
              确认直接驳回
            </AsyncButton>

            <AsyncButton
              v-else-if="activeAction === 'supersede'"
              type="submit"
              kind="primary"
              class="scs-decision-form__control-36 scs-decision-form__submit-supersede"
              :pending="pending"
            >
              确认标记替代并关闭
            </AsyncButton>

            <AsyncButton
              v-else-if="activeAction === 'internalNote'"
              type="submit"
              kind="primary"
              class="scs-decision-form__control-36 scs-decision-form__submit-internal"
              :pending="commentPending"
              :cooldown="commentCooldown"
            >
              保存内部备注
            </AsyncButton>
          </div>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style>
.scs-decision-form {
  background: var(--scs-bg-page);
  border-radius: 0px !important;
}

/* Shared helper classes (also reused by ReviewItemView & SyncPanel) */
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
  display: flex;
  flex-direction: column;
  gap: 10px;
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
  overflow-wrap: anywhere;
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
  line-height: 1.45;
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
  min-height: 84px;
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
  font-size: 12px;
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
  flex: none;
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

/* Slim Sticky Bottom Action Bar */
.scs-admin-console .scs-admin-action-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-height: 58px;
  padding: 10px 16px;
  background: var(--scs-bg-page);
  border-top: 1px solid var(--scs-line);
  border-radius: 0px !important;
}

.scs-decision-form__decided {
  font-size: 13px;
}

.scs-decision-form__bar-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  flex: 1 1 220px;
}

.scs-decision-form__bar-hint {
  color: var(--scs-text-subtle);
  font-size: 12.5px;
  line-height: 1.4;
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
  padding: 5px 14px !important;
  font-size: 13px !important;
  border-radius: 2px !important;
}

.scs-decision-form__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
}

.scs-decision-form__trigger-internal.is-active {
  background: var(--scs-indigo-bg);
  border-color: var(--scs-indigo-border);
  color: var(--scs-indigo-text) !important;
}

.scs-decision-form__trigger-changes.is-active,
.scs-decision-form__trigger-reject.is-active {
  background: var(--scs-danger-bg);
  border-color: var(--scs-danger);
}

.scs-decision-form__trigger-approve {
  font-weight: 600;
}

.scs-decision-form__trigger-approve.is-active {
  background: var(--scs-success-hover);
  border-color: var(--scs-success-hover);
}

.scs-decision-form__approve-btn {
  font-weight: 600;
}

.scs-admin-console .scs-decision-form__reject-btn {
  background: var(--scs-danger);
  border-color: var(--scs-danger);
  color: var(--scs-danger-contrast) !important;
  font-weight: 600;
}

.scs-admin-console .scs-decision-form__reject-btn:hover:not(:disabled) {
  background: var(--scs-danger-hover);
  border-color: var(--scs-danger-hover);
  color: var(--scs-danger-contrast) !important;
}

/* Mobile-only Backdrop (never rendered on desktop to keep diff/attachments interactive) */
.scs-review-drawer-backdrop {
  display: none;
}

/* Non-blocking Right-side Drawer (Desktop) */
dialog.scs-review-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  width: min(440px, 42vw);
  max-width: 100vw;
  height: 100svh;
  max-height: 100svh;
  margin: 0;
  padding: 0;
  z-index: 30;
  border: 0;
  border-left: 1px solid var(--scs-line-strong);
  border-radius: 0px !important;
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-family: var(--scs-font-sans);
  box-shadow: -8px 0 28px rgba(15, 23, 42, 0.12);
  overscroll-behavior: contain;
  box-sizing: border-box;
}

:root.dark .scs-admin-console dialog.scs-review-drawer,
.dark .scs-admin-console dialog.scs-review-drawer {
  box-shadow: -10px 0 32px rgba(0, 0, 0, 0.45);
}

dialog.scs-review-drawer[open] {
  display: flex;
  flex-direction: column;
}

.scs-review-drawer__form {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.scs-review-drawer__head {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
}

.scs-review-drawer__head-main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.scs-review-drawer__head-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-review-drawer__code {
  font-size: 12px;
  font-weight: 600;
  color: var(--scs-text-subtle);
}

.scs-review-drawer__title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 16px !important;
  font-weight: 650 !important;
  line-height: 1.35 !important;
  color: var(--scs-text-primary) !important;
}

.scs-admin-console .scs-review-drawer__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  min-height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 2px !important;
  background: transparent;
  color: var(--scs-text-secondary);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.scs-admin-console .scs-review-drawer__close:hover:not(:disabled) {
  background: var(--scs-bg-soft);
  border-color: var(--scs-line);
  color: var(--scs-text-primary);
}

.scs-review-drawer__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  overscroll-behavior: contain;
}

.scs-review-drawer__callout {
  padding: 10px 12px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--scs-text-secondary);
}

.scs-review-drawer__callout--warning {
  background: var(--scs-warning-bg);
  border-color: var(--scs-warning-border);
  color: var(--scs-warning-text);
}

.scs-review-drawer__callout--danger {
  background: var(--scs-danger-bg);
  border-color: var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-review-drawer__callout--info {
  background: var(--scs-indigo-bg);
  border-color: var(--scs-indigo-border);
  color: var(--scs-indigo-text);
}

.scs-review-drawer__callout-text {
  margin: 0 !important;
  color: inherit !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
}

.scs-review-drawer__callout-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.scs-admin-console .scs-review-drawer__switch-link {
  padding: 2px 0;
  min-height: auto;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.scs-review-drawer__fieldset {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-review-drawer__legend {
  padding: 0 4px;
  font-size: 13px;
  font-weight: 640;
  color: var(--scs-text-primary);
}

.scs-review-drawer__section {
  padding: 12px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-review-drawer__section--conflict {
  background: color-mix(in srgb, var(--scs-warning-bg) 45%, var(--scs-bg-page));
  border-color: var(--scs-warning-border);
}

.scs-review-drawer__quote-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-review-drawer__chips-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-drawer__chips-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--scs-text-secondary);
}

.scs-review-drawer__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-admin-console .scs-review-drawer__chip {
  min-height: 28px !important;
  height: auto;
  padding: 3px 9px !important;
  font-size: 12px !important;
  font-weight: 520;
  border-radius: 2px !important;
}

.scs-review-drawer__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.scs-review-drawer__field--grow {
  flex: 1 1 auto;
}

.scs-review-drawer__field-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scs-review-drawer__label {
  font-size: 13px;
  font-weight: 640;
  color: var(--scs-text-primary);
  line-height: 1.4;
}

.scs-review-drawer__counter {
  font-size: 11.5px;
  color: var(--scs-text-subtle);
  white-space: nowrap;
}

.scs-review-drawer__help {
  margin: 0 !important;
  font-size: 12px !important;
  line-height: 1.5 !important;
  color: var(--scs-text-subtle) !important;
}

.scs-review-drawer__select {
  width: 100%;
  font-weight: 540;
}

/* Modern Web Guidance: auto-sizing vertical textarea with manual resize preserved */
.scs-review-drawer__textarea {
  width: 100%;
  height: auto;
  field-sizing: content;
  min-height: 162px;
  min-block-size: 7lh;
  max-block-size: 20lh;
  resize: vertical;
  padding: 10px 12px !important;
  font-size: 13.5px !important;
  line-height: 1.62 !important;
  white-space: pre-wrap;
}

.scs-review-drawer__textarea--compact {
  min-height: 98px;
  min-block-size: 4lh;
  max-block-size: 12lh;
}

.scs-review-drawer__alert {
  flex: none;
  padding: 9px 16px;
  border-top: 1px solid var(--scs-danger-border);
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 12.5px;
  font-weight: 560;
  line-height: 1.5;
}

.scs-review-drawer__foot {
  flex: none;
  padding: 12px 16px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-review-drawer__foot-hint {
  margin: 0 !important;
  font-size: 12px !important;
  line-height: 1.45 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-review-drawer__foot-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

/* Responsive: Mobile Bottom Sheet Drawer <= 760px */
@media (max-width: 760px) {
  .scs-decision-form__quote-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-admin-console .scs-decision-form__control-34,
  .scs-admin-console .scs-decision-form__control-36 {
    min-height: 44px !important;
    height: auto;
    font-size: max(16px, 1em) !important;
  }

  .scs-admin-console .scs-review-drawer__close {
    width: 44px;
    height: 44px;
    min-height: 44px;
  }

  .scs-admin-console .scs-review-drawer__chip {
    min-height: 36px !important;
    padding: 5px 10px !important;
    font-size: 13px !important;
  }

  .scs-review-drawer__textarea {
    font-size: max(16px, 1em) !important;
    min-height: 140px;
    min-block-size: 6lh;
    max-block-size: 14lh;
  }

  .scs-review-drawer__textarea--compact {
    min-height: 92px;
    min-block-size: 3.5lh;
  }

  .scs-decision-form__bar-meta {
    width: 100%;
    flex-basis: 100%;
  }

  .scs-decision-form__bar-hint {
    display: none;
  }

  .scs-decision-form__actions {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .scs-decision-form__actions .scs-btn {
    width: 100%;
  }

  .scs-review-drawer-backdrop {
    display: block;
    position: fixed;
    inset: 0;
    z-index: 29;
    background: rgba(15, 23, 42, 0.42);
  }

  dialog.scs-review-drawer {
    inset: auto 0 0 0;
    width: 100%;
    max-width: 100vw;
    height: auto;
    max-height: 86svh;
    border-left: 0;
    border-top: 2px solid var(--scs-line-strong);
    box-shadow: 0 -10px 30px rgba(15, 23, 42, 0.22);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  .scs-review-drawer__foot-actions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  }

  .scs-review-drawer__foot-actions .scs-btn {
    width: 100%;
  }
}
</style>
