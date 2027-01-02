<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import {
  adminSubmissionResponseSchema,
  approveResponseSchema,
  claimResponseSchema,
  queueResponseSchema,
  releaseResponseSchema,
  reviewCommentResponseSchema,
  reviewDecisionResponseSchema,
  supersedeSubmissionResponseSchema,
  type AdminSubmissionDetail,
  type AiPrereviewState,
  type ApproveInput,
  type QueueItem,
  type QueueSummaryCounts,
  type ReviewNoteInput,
  type SupersedeSubmissionInput,
} from '@scswiki/shared/contracts/admin';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import { docFileOf, type SubmissionType } from '@scswiki/shared/contracts/submissions';
import { submissionTypes } from '@scswiki/shared/enums';
import { ROUTES } from '@scswiki/shared/routes';
import { courseMaterials } from '../../../materials';
import { listAllAdminGitClaimsByStatus, type AdminGitClaimItem } from '../../api/admin-claims';
import type { AdminAttachmentItem } from '../../api/attachment-scan';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { isExternalHttpHref, renderSafeMarkdown } from '../../api/safe-links';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import AiPrereviewCard from '../ui/AiPrereviewCard.vue';
import AttachmentList from '../ui/AttachmentList.vue';
import ClaimsReviewPanel from '../ui/ClaimsReviewPanel.vue';
import DecisionForm, { type ReviewDrawerAction } from '../ui/DecisionForm.vue';
import DiffView, { type DiffMetaRow } from '../ui/DiffView.vue';
import ReviewShell, {
  avatarInitial,
  channelBadge,
  formatBytes,
  formatDateTime,
  formatTicketCode,
  GIT_SYNC_STATUS_LABELS,
  gitSyncStatusTagClass,
  SUBMISSION_STATUS_LABELS,
  SUBMISSION_TYPE_LABELS,
  submissionStatusTagClass,
  submissionTypeTagClass,
  type QueueCounts,
  type QueueScope,
  type ResolvedStatusFilter,
  type ReviewConsoleTab,
} from '../ui/ReviewShell.vue';
import StateBlock from '../ui/StateBlock.vue';
import SyncPanel from '../ui/SyncPanel.vue';

const props = withDefaults(
  defineProps<{
    mode?: 'item' | 'queue';
  }>(),
  {
    mode: 'item',
  },
);

const WARNING_CODE_LABELS: Record<AdminSubmissionDetail['warnings'][number]['code'], string> = {
  phone_number: '隐私核对 · 疑似手机号',
  id_number: '隐私核对 · 疑似身份证号',
  student_number: '隐私核对 · 疑似学号',
  qq_group: '隐私核对 · 疑似群号/QQ号',
  privacy_boundary: '隐私与合规边界提醒',
  av_not_configured: '扫描提示 · 未配置病毒引擎',
  av_suspicious: '安全警示 · 病毒引擎发现可疑特征',
  av_degraded: '扫描降级 · 病毒扫描超时或受限',
};

const REVIEW_ACTION_LABELS: Record<AdminSubmissionDetail['history'][number]['action'], string> = {
  claim: '认领工单',
  release: '释放认领',
  approve: '审核通过',
  reject: '直接驳回',
  request_changes: '退回修改',
  comment: '内部备注',
};

const QUICK_FIX_ISSUE_LABELS: Record<string, string> = {
  typo: '错别字 / 语病标点',
  outdated: '政策或时间信息过期',
  broken_link: '链接失效或路径变更',
  wrong_fact: '事实或数据有误',
  other: '其他勘误建议',
};

const GUIDE_SECTION_LABELS: Record<string, string> = {
  study: '课程学习 (/study/)',
  development: '技术开发 (/development/)',
  competitions: '竞赛科研 (/competitions/)',
  career: '升学就业 (/career/)',
  campus: '校园生活 (/campus/)',
  research: '科研实践 (/research/)',
};

const RIGHTS_BASIS_LABELS: Record<string, string> = {
  author: '本人原创整理（CC BY-SA 4.0 已确认）',
  group: '课程/项目小组成员共同授权（CC BY-SA 4.0 已确认）',
  public_source: '来自允许公开转载的可靠来源',
};

const session = useSession();
const query = useQueryParams(['id', 'state', 'status', 'type', 'tab'] as const);
const uid = useId();
const commentInputId = `scs-review-comment-${uid}`;

function parseScopeFromQuery(stateRaw: string, statusRaw: string): QueueScope {
  if (
    stateRaw === 'available' ||
    stateRaw === 'mine' ||
    stateRaw === 'all' ||
    stateRaw === 'changes_requested' ||
    stateRaw === 'resolved'
  ) {
    return stateRaw;
  }
  if (statusRaw === 'in_review') return 'mine';
  if (statusRaw === 'submitted') return 'available';
  if (statusRaw === 'changes_requested') return 'changes_requested';
  if (statusRaw === 'approved' || statusRaw === 'rejected' || statusRaw === 'withdrawn') {
    return 'resolved';
  }
  return 'available';
}

function parseResolvedStatusFromQuery(statusRaw: string): ResolvedStatusFilter {
  if (statusRaw === 'approved' || statusRaw === 'rejected' || statusRaw === 'withdrawn') {
    return statusRaw;
  }
  return '';
}

function parseTypeFromQuery(raw: string): SubmissionType | '' {
  return (submissionTypes as readonly string[]).includes(raw) ? (raw as SubmissionType) : '';
}

function parseTabFromQueryAndHash(rawTab: string): ReviewConsoleTab {
  if (rawTab === 'claims') return 'claims';
  if (rawTab === 'sync') return 'sync';
  if (typeof window !== 'undefined') {
    const hash = window.location.hash.replace(/^#/, '').trim().toLowerCase();
    if (hash === 'claims') return 'claims';
    if (hash === 'sync') return 'sync';
  }
  return 'tickets';
}

const queueState = ref<QueueScope>(
  parseScopeFromQuery(query.values.value.state, query.values.value.status),
);
const resolvedStatusFilter = ref<ResolvedStatusFilter>(
  parseResolvedStatusFromQuery(query.values.value.status),
);
const typeFilter = ref<SubmissionType | ''>(parseTypeFromQuery(query.values.value.type));
const requestedTab = ref<ReviewConsoleTab>(parseTabFromQueryAndHash(query.values.value.tab));
const searchQuery = ref('');

const queueItems = ref<QueueItem[]>([]);
const allQueueSnapshot = ref<QueueItem[]>([]);
const serverQueueCounts = ref<QueueSummaryCounts | null>(null);
const queueNextCursor = ref<string | null>(null);
const queueLoading = ref(false);
const queueLoadingMore = ref(false);
const queueError = ref('');

const selectedId = ref<string>(query.values.value.id || '');
const detail = ref<AdminSubmissionDetail | null>(null);
const detailLoading = ref(false);
const detailError = ref('');
const detailErrorState = ref<'error' | 'offline'>('error');

const claimPending = ref(false);
const claimCooldown = ref(0);
const decisionPending = ref(false);
const activeDrawerAction = ref<ReviewDrawerAction | null>(null);
const commentText = ref('');
const commentPending = ref(false);
const commentCooldown = ref(0);
const localInternalNotes = ref<Record<number, string>>({});

const compareAgainstBase = ref(false);
const previewRawMarkdown = ref(false);

const reviewedCount = ref(0);
const pendingClaimsSnapshot = ref<AdminGitClaimItem[]>([]);
const claimsPendingCount = ref(0);
const claimsReviewedCount = ref(0);
const actionNotice = ref('');
const actionError = ref('');

const nowTick = ref(Date.now());
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let asyncCheckPollTimer: ReturnType<typeof setInterval> | null = null;
let asyncCheckPollTicks = 0;
let queueReqSeq = 0;
let detailReqSeq = 0;
let claimsCountSeq = 0;
let inFlightDetailId = '';

const isReviewerReady = computed(
  () =>
    apiAvailable &&
    session.status.value === 'authenticated' &&
    Boolean(session.user.value) &&
    session.isReviewer.value,
);

const queueCounts = computed<QueueCounts>(() => {
  if (serverQueueCounts.value) {
    return {
      available: serverQueueCounts.value.available,
      mine: serverQueueCounts.value.mine,
      all: serverQueueCounts.value.pendingTotal,
      changesRequested: serverQueueCounts.value.changesRequested,
      resolved: serverQueueCounts.value.resolved,
    };
  }
  const source = allQueueSnapshot.value;
  return {
    available: source.filter((item) => item.status === 'submitted' && item.claim === null).length,
    mine: source.filter((item) => item.claim?.isMine === true).length,
    all: source.length,
    changesRequested: 0,
    resolved: 0,
  };
});

const emptyWorkspaceTitle = computed(() => {
  if (queueState.value === 'changes_requested') {
    return '当前没有退回待修改的工单';
  }
  if (queueState.value === 'resolved') {
    return '当前筛选条件下没有已处理工单';
  }
  return '当前没有待审核的工单';
});

const emptyWorkspaceText = computed(() => {
  if (queueState.value === 'changes_requested') {
    return '所有曾退回修改的投稿均已重新提交或处理完毕。';
  }
  if (queueState.value === 'resolved') {
    return '可切换上方状态标签回查待审工单或查看下方的 Git 自动同步进度。';
  }
  return '待审队列已全部处理完毕。你可以在下方查看已过审投稿的 Git 自动同步进度。';
});

const returnToPath = computed(() => {
  if (props.mode === 'item' && selectedId.value) {
    return `/review/item?id=${encodeURIComponent(selectedId.value)}`;
  }
  return '/review/';
});

const isSelfSubmission = computed(() => {
  if (!detail.value || !session.user.value) return false;
  return session.user.value.handle === detail.value.author.handle;
});

const isAdmin = computed(() => session.user.value?.role === 'admin');

const activeTab = computed<ReviewConsoleTab>(() => {
  if (requestedTab.value === 'claims') {
    return isAdmin.value ? 'claims' : 'tickets';
  }
  return requestedTab.value;
});

const isDecidable = computed(() => {
  const st = detail.value?.submission.status;
  return st === 'submitted' || st === 'in_review';
});

const claimCountdownLabel = computed(() => {
  const exp = detail.value?.claim?.expiresAt;
  if (!exp) return '';
  const ms = Date.parse(exp);
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.floor((ms - nowTick.value) / 1000);
  if (diffSec <= 0) return '认领即将超时';
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `剩余 ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
});

const ticketCode = computed(() =>
  detail.value ? formatTicketCode(detail.value.submission.id) : '#SUB-000000',
);

const targetDocFile = computed(() => {
  const p = detail.value?.submission.pagePath;
  if (!p) return '—';
  return docFileOf(p);
});

const payloadRecord = computed<Record<string, unknown>>(() => {
  if (!detail.value) return {};
  return detail.value.submission.payload as Record<string, unknown>;
});

const afterColTitle = computed(() => `用户提交新增 / 修改 (${ticketCode.value})`);

// 1. Markdown Diff (page_revision)
const markdownBeforeText = computed(() => {
  if (!detail.value || detail.value.diff.kind !== 'markdown') return '';
  // A submitted body is trimmed, so trim this side too. Otherwise every revision seems to delete a line.
  return (compareAgainstBase.value ? detail.value.diff.before : detail.value.diff.current).trim();
});

const markdownBeforeTitle = computed(() => {
  if (!detail.value || detail.value.diff.kind !== 'markdown') return '当前线上版本 (main)';
  if (compareAgainstBase.value) {
    const commit =
      typeof payloadRecord.value.baseCommit === 'string'
        ? payloadRecord.value.baseCommit.slice(0, 7)
        : 'base';
    return `作者投稿时基准版本 (${commit})`;
  }
  return `当前线上版本 (main · ${detail.value.diff.currentSha256.slice(0, 7)})`;
});

const markdownMetaRows = computed<DiffMetaRow[]>(() => {
  if (!detail.value || detail.value.diff.kind !== 'markdown') return [];
  const beforeLines = markdownBeforeText.value ? markdownBeforeText.value.split('\n').length : 0;
  const afterLines = detail.value.diff.after ? detail.value.diff.after.split('\n').length : 0;
  const delta = afterLines - beforeLines;
  const deltaText = delta > 0 ? ` (+${delta})` : delta < 0 ? ` (${delta})` : '';
  return [
    {
      before: `目标文件：${targetDocFile.value}`,
      after: `修订摘要：${String(payloadRecord.value.summary ?? detail.value.submission.title)}`,
      changed: true,
    },
    {
      before: `正文行数：${beforeLines} 行`,
      after: `正文行数：${afterLines} 行${deltaText}`,
      changed: beforeLines !== afterLines,
    },
  ];
});

// 2. Quote Diff (quick_fix)
const quoteMetaRows = computed<DiffMetaRow[]>(() => {
  if (!detail.value || detail.value.diff.kind !== 'quote') return [];
  const issueKey = String(payloadRecord.value.issue ?? 'other');
  const issueLabel = QUICK_FIX_ISSUE_LABELS[issueKey] ?? issueKey;
  return [
    {
      before: `目标文件：${targetDocFile.value}`,
      after: `勘误类型：${issueLabel}`,
      changed: true,
    },
    {
      before: `源文匹配数：${detail.value.diff.matchCount} 处`,
      after:
        detail.value.diff.matchCount === 1
          ? '唯一定位通过（过审后自动替换该处文本）'
          : `匹配 ${detail.value.diff.matchCount} 处（需在底部指定唯一定位原文或标记已修复）`,
      changed: detail.value.diff.matchCount === 1,
    },
  ];
});

// 3. Structured Side-by-Side Diff for course_material (matching review-console-desktop-v01.jpg!)
const courseMaterialComparison = computed(() => {
  if (!detail.value || detail.value.submission.type !== 'course_material') {
    return null;
  }
  const p = payloadRecord.value;
  const courseKey = typeof p.courseKey === 'string' ? p.courseKey : '';
  const categoryTitle = typeof p.category === 'string' ? p.category : '知识点笔记';
  const semester = typeof p.semester === 'string' ? p.semester : '';
  const description = typeof p.description === 'string' ? p.description : '';
  const rights = (p.rights && typeof p.rights === 'object' ? p.rights : {}) as Record<
    string,
    unknown
  >;
  const basis = typeof rights.basis === 'string' ? rights.basis : 'author';
  const basisLabel = RIGHTS_BASIS_LABELS[basis] ?? basis;
  const statement = typeof rights.statement === 'string' ? rights.statement : '';
  const sourceName = typeof rights.sourceName === 'string' ? rights.sourceName : '';
  const sourceUrl = typeof rights.sourceUrl === 'string' ? rights.sourceUrl : '';

  const courseRecord = (
    courseMaterials as Record<
      string,
      {
        title: string;
        directory: string;
        categories: Array<{
          title: string;
          resources: Array<{
            title: string;
            files: Array<{ title: string; href: string; format: string }>;
          }>;
        }>;
      }
    >
  )[courseKey];

  const courseTitle = courseRecord?.title ?? (courseKey || '课程目录');
  const totalExisting = courseRecord
    ? courseRecord.categories.reduce((acc, cat) => acc + cat.resources.length, 0)
    : 0;
  const matchedCat = courseRecord?.categories.find((cat) => cat.title === categoryTitle);
  const sampleResources = matchedCat?.resources.slice(-2) ?? [];

  const beforeLines: string[] = [`### ${categoryTitle}`];
  if (sampleResources.length === 0) {
    beforeLines.push(`- （待补充：${courseTitle}${categoryTitle}）`);
  } else {
    for (const res of sampleResources) {
      const f = res.files[0];
      beforeLines.push(`- [${f?.title ?? res.title}](${f?.href ?? `/materials/${courseKey}/`})`);
    }
  }

  const afterLines: string[] = [`### ${categoryTitle}`];
  for (const res of sampleResources) {
    const f = res.files[0];
    afterLines.push(`- [${f?.title ?? res.title}](${f?.href ?? `/materials/${courseKey}/`})`);
  }

  const payloadFiles = Array.isArray(p.files)
    ? (p.files as Array<{ attachmentId?: string; title?: string; role?: string }>)
    : [];
  const attachments = detail.value.submission.attachments;

  if (attachments.length > 0) {
    attachments.forEach((att, idx) => {
      const pf = payloadFiles.find((item) => item.attachmentId === att.id) ?? payloadFiles[idx];
      const displayTitle = pf?.title ?? att.fileName;
      const roleTag = pf?.role ? ` [${pf.role}]` : '';
      const pubSlug =
        detail.value?.publicNames[att.id] ?? `${courseKey || 'course'}-material-${idx + 1}`;
      const extIdx = att.fileName.lastIndexOf('.');
      const ext = extIdx > 0 ? att.fileName.slice(extIdx).toLowerCase() : '.pdf';
      afterLines.push(
        `- [${displayTitle}](r2://${pubSlug}${ext})${roleTag} · ${formatBytes(att.sizeBytes)}`,
      );
    });
  } else {
    afterLines.push(`- [${detail.value.submission.title}](r2://${courseKey}-material-1.pdf)`);
  }

  const creditName =
    detail.value.submission.creditMode === 'anonymous'
      ? '匿名同学'
      : detail.value.author.displayName;
  const semText = semester ? ` · ${semester}` : '';
  afterLines.push(`  > 贡献者：${creditName}${semText} · CC BY-SA 4.0`);
  if (description) {
    afterLines.push(`  > 说明：${description}`);
  }

  const submittedDate = formatDateTime(
    detail.value.submission.submittedAt ?? detail.value.submission.updatedAt,
  ).slice(0, 10);

  const metaRows: DiffMetaRow[] = [
    {
      before: `所属课程：${courseTitle}（${categoryTitle}）`,
      after: `所属课程：${courseTitle}（${categoryTitle}${semText}）`,
      changed: Boolean(semester),
    },
    {
      before: `课程资料数：${totalExisting} 份`,
      after: `课程资料数：${totalExisting + 1} 份 (+1)`,
      changed: true,
    },
    {
      before: '目录状态：当前线上版本 (main)',
      after: `最后更新：${submittedDate} · ${basisLabel}`,
      changed: true,
    },
  ];

  return {
    courseTitle,
    courseKey,
    categoryTitle,
    semester,
    description,
    basisLabel,
    statement,
    sourceName,
    sourceUrl,
    payloadFiles,
    metaRows,
    beforeText: beforeLines.join('\n'),
    afterText: afterLines.join('\n'),
  };
});

// 4. Structured markdown preview for event_entry & faq_guide
const structuredMarkdownSource = computed(() => {
  if (!detail.value) return '';
  const t = detail.value.submission.type;
  const p = payloadRecord.value;
  if (t === 'event_entry') {
    return typeof p.body === 'string' ? p.body : '';
  }
  if (t === 'faq_guide') {
    if (p.kind === 'faq') {
      return typeof p.answer === 'string' ? p.answer : '';
    }
    return typeof p.body === 'string' ? p.body : '';
  }
  return '';
});

const renderedSafeHtml = computed(() => {
  if (!structuredMarkdownSource.value) return '';
  return renderSafeMarkdown(structuredMarkdownSource.value);
});

const sourceUrlsList = computed<string[]>(() => {
  const raw = payloadRecord.value.sourceUrls;
  if (!Array.isArray(raw)) return [];
  return raw.filter((u): u is string => typeof u === 'string' && isExternalHttpHref(u));
});

const faqSourcesList = computed<Array<{ name: string; url: string }>>(() => {
  const raw = payloadRecord.value.sources;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is { name: string; url: string } =>
    Boolean(
      item &&
      typeof item === 'object' &&
      typeof (item as { name?: unknown }).name === 'string' &&
      typeof (item as { url?: unknown }).url === 'string' &&
      isExternalHttpHref((item as { url: string }).url),
    ),
  );
});

const eventSummary = computed(() => {
  if (!detail.value || detail.value.submission.type !== 'event_entry') {
    return null;
  }
  const p = payloadRecord.value;
  const ev = p.event && typeof p.event === 'object' ? (p.event as Record<string, unknown>) : null;
  const ov =
    ev?.overview && typeof ev.overview === 'object'
      ? (ev.overview as Record<string, unknown>)
      : null;
  const officialUrl =
    typeof ev?.officialUrl === 'string' && isExternalHttpHref(ev.officialUrl) ? ev.officialUrl : '';
  const references = Array.isArray(p.references)
    ? p.references.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    organizer: typeof p.organizer === 'string' ? p.organizer : '—',
    description: typeof p.description === 'string' ? p.description : '—',
    kind: typeof ev?.kind === 'string' ? ev.kind : '',
    topic: typeof ev?.topic === 'string' ? ev.topic : '',
    scopeLabel: ev?.scope === 'series' ? '常设系列活动' : '具体届次',
    beginner: Boolean(ev?.beginner),
    schedule: typeof ev?.schedule === 'string' ? ev.schedule : '—',
    officialUrl,
    overview: ov
      ? {
          format: String(ov.format ?? '—'),
          focus: String(ov.focus ?? '—'),
          preparation: String(ov.preparation ?? '—'),
          deliverable: String(ov.deliverable ?? '—'),
        }
      : null,
    references,
  };
});

async function loadQueue(): Promise<void> {
  if (!isReviewerReady.value) return;
  const seq = ++queueReqSeq;
  queueLoading.value = true;
  queueError.value = '';

  try {
    const api = useApi();
    const activeStatusParam =
      queueState.value === 'resolved' && resolvedStatusFilter.value
        ? resolvedStatusFilter.value
        : undefined;

    const scopedRes = await api.request(ROUTES.adminQueue, {
      method: 'GET',
      query: {
        state: queueState.value,
        status: activeStatusParam,
        type: typeFilter.value || undefined,
      },
      schema: queueResponseSchema,
    });

    let fallbackAllRes: typeof scopedRes | null = null;
    if (!scopedRes.counts) {
      fallbackAllRes =
        queueState.value === 'all' && !typeFilter.value && !activeStatusParam
          ? scopedRes
          : await api
              .request(ROUTES.adminQueue, {
                method: 'GET',
                query: { state: 'all' },
                schema: queueResponseSchema,
              })
              .catch(() => null);
    }

    if (seq !== queueReqSeq) return;
    queueItems.value = scopedRes.items;
    queueNextCursor.value = scopedRes.nextCursor;
    queueLoadingMore.value = false;
    serverQueueCounts.value = scopedRes.counts ?? null;
    if (fallbackAllRes) {
      allQueueSnapshot.value = fallbackAllRes.items;
    }

    // Auto-select first ticket if none is currently selected
    if (!selectedId.value && scopedRes.items.length > 0) {
      const firstId = scopedRes.items[0]!.id;
      selectedId.value = firstId;
      if (props.mode === 'item') {
        query.set({ id: firstId });
      }
    } else if (
      props.mode === 'queue' &&
      selectedId.value &&
      scopedRes.items.length > 0 &&
      !scopedRes.items.some((q) => q.id === selectedId.value)
    ) {
      selectedId.value = scopedRes.items[0]!.id;
    } else if (props.mode === 'queue' && scopedRes.items.length === 0) {
      selectedId.value = '';
      detail.value = null;
    }
  } catch (err) {
    if (seq !== queueReqSeq) return;
    queueError.value = err instanceof ApiError ? err.message : '加载审核工单队列失败，请稍后重试。';
  } finally {
    if (seq === queueReqSeq) {
      queueLoading.value = false;
    }
  }
}

async function loadMoreQueue(): Promise<void> {
  if (
    !isReviewerReady.value ||
    queueLoading.value ||
    queueLoadingMore.value ||
    !queueNextCursor.value
  ) {
    return;
  }

  const seq = queueReqSeq;
  const cursor = queueNextCursor.value;
  queueLoadingMore.value = true;
  actionError.value = '';

  try {
    const activeStatusParam =
      queueState.value === 'resolved' && resolvedStatusFilter.value
        ? resolvedStatusFilter.value
        : undefined;

    const moreRes = await useApi().request(ROUTES.adminQueue, {
      method: 'GET',
      query: {
        state: queueState.value,
        status: activeStatusParam,
        type: typeFilter.value || undefined,
        cursor,
      },
      schema: queueResponseSchema,
    });

    if (seq !== queueReqSeq) return;
    const seenIds = new Set(queueItems.value.map((item) => item.id));
    const appended = moreRes.items.filter((item) => !seenIds.has(item.id));
    queueItems.value = [...queueItems.value, ...appended];
    queueNextCursor.value = moreRes.nextCursor;
    if (moreRes.counts) {
      serverQueueCounts.value = moreRes.counts;
    }
  } catch (err) {
    if (seq !== queueReqSeq) return;
    actionError.value =
      err instanceof ApiError ? err.message : '加载更多历史工单失败，请稍后重试。';
  } finally {
    if (seq === queueReqSeq) {
      queueLoadingMore.value = false;
    }
  }
}

async function loadDetail(id: string): Promise<void> {
  if (!isReviewerReady.value || !id) {
    detail.value = null;
    detailError.value = '';
    return;
  }

  const seq = ++detailReqSeq;
  inFlightDetailId = id;
  detailLoading.value = true;
  detailError.value = '';
  compareAgainstBase.value = false;
  previewRawMarkdown.value = false;
  activeDrawerAction.value = null;
  commentText.value = '';
  localInternalNotes.value = {};

  try {
    const res = await useApi().request(ROUTES.adminSubmission(id), {
      method: 'GET',
      schema: adminSubmissionResponseSchema,
    });
    if (seq !== detailReqSeq) return;
    detail.value = res;
  } catch (err) {
    if (seq !== detailReqSeq) return;
    detail.value = null;
    if (err instanceof ApiError) {
      detailErrorState.value = err.kind === 'offline' ? 'offline' : 'error';
      detailError.value = err.message;
    } else {
      detailErrorState.value = 'error';
      detailError.value = '暂时无法载入该工单详情，请稍后再试。';
    }
  } finally {
    if (seq === detailReqSeq) {
      detailLoading.value = false;
      inFlightDetailId = '';
    }
  }
}

async function loadPendingClaimsSummary(): Promise<void> {
  if (!isReviewerReady.value || !isAdmin.value) {
    pendingClaimsSnapshot.value = [];
    claimsPendingCount.value = 0;
    return;
  }
  const seq = ++claimsCountSeq;
  try {
    const items = await listAllAdminGitClaimsByStatus('pending');
    if (seq !== claimsCountSeq) return;
    pendingClaimsSnapshot.value = items;
    claimsPendingCount.value = items.length;
  } catch {
    // Keep non-blocking count badge silent if background fetch fails; ClaimsReviewPanel shows full retry state.
  }
}

watch(
  [isReviewerReady, isAdmin] as const,
  ([ready, admin]) => {
    if (ready) {
      void loadQueue();
      if (admin) {
        void loadPendingClaimsSummary();
      } else {
        pendingClaimsSnapshot.value = [];
        claimsPendingCount.value = 0;
      }
      if (selectedId.value) {
        void loadDetail(selectedId.value);
      }
    }
  },
  { immediate: true },
);

watch(
  () => query.values.value,
  (q) => {
    const nextScope = parseScopeFromQuery(q.state, q.status);
    const nextResolvedStatus = parseResolvedStatusFromQuery(q.status);
    const nextType = parseTypeFromQuery(q.type);
    const nextTab = parseTabFromQueryAndHash(q.tab);
    let queueChanged = false;

    if (nextScope !== queueState.value) {
      queueState.value = nextScope;
      queueChanged = true;
    }
    if (nextResolvedStatus !== resolvedStatusFilter.value) {
      resolvedStatusFilter.value = nextResolvedStatus;
      queueChanged = true;
    }
    if (nextType !== typeFilter.value) {
      typeFilter.value = nextType;
      queueChanged = true;
    }
    if (nextTab !== requestedTab.value) {
      requestedTab.value = nextTab;
    }
    if (q.id && q.id !== selectedId.value) {
      selectedId.value = q.id;
    }
    if (queueChanged && isReviewerReady.value) {
      void loadQueue();
    }
  },
);

watch(selectedId, (nextId, prevId) => {
  if (nextId && nextId !== prevId && isReviewerReady.value && nextId !== inFlightDetailId) {
    actionError.value = '';
    void loadDetail(nextId);
  }
});

function handleHashChange(): void {
  if (typeof window === 'undefined') return;
  const hash = window.location.hash.replace(/^#/, '').trim().toLowerCase();
  if (hash === 'claims') {
    requestedTab.value = 'claims';
  } else if (hash === 'sync') {
    requestedTab.value = 'sync';
  } else if (hash === 'tickets') {
    requestedTab.value = 'tickets';
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    handleHashChange();
    window.addEventListener('hashchange', handleHashChange);
    countdownTimer = setInterval(() => {
      nowTick.value = Date.now();
    }, 1_000);
  }
});

function stopAsyncCheckPolling(): void {
  if (asyncCheckPollTimer) {
    clearInterval(asyncCheckPollTimer);
    asyncCheckPollTimer = null;
  }
  asyncCheckPollTicks = 0;
}

function needsAsyncCheckPolling(current: AdminSubmissionDetail | null): boolean {
  if (!current) return false;
  const aiPending =
    current.aiPrereview?.status === 'pending' || current.aiPrereview?.status === 'running';
  const avPending = current.submission.attachments.some(
    (att) => att.status === 'uploaded' || att.status === 'scanning',
  );
  return aiPending || avPending;
}

async function pollDetailSilently(): Promise<void> {
  const current = detail.value;
  if (!current || !isReviewerReady.value) {
    stopAsyncCheckPolling();
    return;
  }
  asyncCheckPollTicks += 1;
  if (asyncCheckPollTicks > 24) {
    stopAsyncCheckPolling();
    return;
  }
  const targetId = current.submission.id;
  try {
    const res = await useApi().request(ROUTES.adminSubmission(targetId), {
      method: 'GET',
      schema: adminSubmissionResponseSchema,
    });
    if (detail.value?.submission.id === targetId) {
      detail.value = res;
      if (!needsAsyncCheckPolling(res)) {
        stopAsyncCheckPolling();
      }
    }
  } catch {
    // Silent background poll; keep existing view intact on transient network hiccup.
  }
}

watch(
  () => [detail.value?.submission.id ?? '', needsAsyncCheckPolling(detail.value)] as const,
  ([, shouldPoll]) => {
    if (!shouldPoll || typeof window === 'undefined') {
      stopAsyncCheckPolling();
      return;
    }
    if (!asyncCheckPollTimer) {
      asyncCheckPollTicks = 0;
      asyncCheckPollTimer = setInterval(() => {
        void pollDetailSilently();
      }, 2_500);
    }
  },
);

function handleAiPrereviewUpdated(nextState: AiPrereviewState): void {
  if (!detail.value) return;
  detail.value = {
    ...detail.value,
    aiPrereview: nextState,
  };
  actionNotice.value = '已提交异步 AI 重新预审任务，完成后将自动更新。';
}

function handleAttachmentRescanned(updatedAtt: AdminAttachmentItem): void {
  if (!detail.value) return;
  detail.value = {
    ...detail.value,
    submission: {
      ...detail.value.submission,
      attachments: detail.value.submission.attachments.map((att) =>
        att.id === updatedAtt.id ? updatedAtt : att,
      ),
    },
  };
  actionNotice.value = `已提交附件「${updatedAtt.fileName}」重新安全扫描任务。`;
}

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('hashchange', handleHashChange);
  }
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  stopAsyncCheckPolling();
});

function handleScopeUpdate(next: QueueScope): void {
  if (queueState.value === next) return;
  queueState.value = next;
  if (next !== 'resolved') {
    resolvedStatusFilter.value = '';
  }
  activeDrawerAction.value = null;
  query.set({
    state: next === 'available' ? undefined : next,
    status:
      next === 'resolved' && resolvedStatusFilter.value ? resolvedStatusFilter.value : undefined,
  });
  void loadQueue();
}

function handleResolvedStatusUpdate(next: ResolvedStatusFilter): void {
  if (resolvedStatusFilter.value === next) return;
  resolvedStatusFilter.value = next;
  query.set({
    state: 'resolved',
    status: next || undefined,
  });
  void loadQueue();
}

function handleTypeUpdate(next: SubmissionType | ''): void {
  if (typeFilter.value === next) return;
  typeFilter.value = next;
  query.set({ type: next || undefined });
  void loadQueue();
}

function handleTabUpdate(next: ReviewConsoleTab): void {
  if (next === 'claims' && !isAdmin.value) return;
  if (requestedTab.value === next) return;
  if (next !== 'tickets') {
    activeDrawerAction.value = null;
  }
  requestedTab.value = next;
  if (typeof window !== 'undefined' && window.location.hash) {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(window.history.state, '', cleanUrl);
  }
  query.set({ tab: next === 'tickets' ? undefined : next });
}

function handleSelectTicket(id: string): void {
  if (!id) return;
  actionNotice.value = '';
  actionError.value = '';
  selectedId.value = id;
  if (props.mode === 'item') {
    query.set({ id }, { push: true });
  }
}

async function handleClaim(): Promise<void> {
  const current = detail.value;
  if (!current || claimPending.value || isSelfSubmission.value) return;
  claimPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    const res = await useApi().request(ROUTES.adminSubmissionClaim(current.submission.id), {
      method: 'POST',
      body: {},
      schema: claimResponseSchema,
    });
    detail.value = {
      ...current,
      claim: res.claim,
      submission: {
        ...current.submission,
        status: 'in_review',
      },
    };
    actionNotice.value = '已认领该工单，认领保护期为 40 分钟。';
    await loadQueue();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) claimCooldown.value = err.retryAfterSeconds;
      actionError.value = err.message;
    } else {
      actionError.value = '认领工单失败，请稍后重试。';
    }
  } finally {
    claimPending.value = false;
  }
}

async function handleRelease(): Promise<void> {
  const current = detail.value;
  if (!current || claimPending.value) return;
  claimPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    await useApi().request(ROUTES.adminSubmissionRelease(current.submission.id), {
      method: 'POST',
      body: {},
      schema: releaseResponseSchema,
    });
    detail.value = {
      ...current,
      claim: null,
      submission: {
        ...current.submission,
        status: 'submitted',
      },
    };
    actionNotice.value = '已释放工单认领，其他维护者可继续接手。';
    await loadQueue();
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) claimCooldown.value = err.retryAfterSeconds;
      actionError.value = err.message;
    } else {
      actionError.value = '释放认领失败，请稍后重试。';
    }
  } finally {
    claimPending.value = false;
  }
}

async function ensureClaimedBeforeDecision(current: AdminSubmissionDetail): Promise<void> {
  if (current.claim?.isMine) return;
  const res = await useApi().request(ROUTES.adminSubmissionClaim(current.submission.id), {
    method: 'POST',
    body: {},
    schema: claimResponseSchema,
  });
  if (detail.value && detail.value.submission.id === current.submission.id) {
    detail.value = {
      ...detail.value,
      claim: res.claim,
      submission: {
        ...detail.value.submission,
        status: 'in_review',
      },
    };
  }
}

async function advanceAfterDecision(decidedId: string, notice: string): Promise<void> {
  activeDrawerAction.value = null;
  reviewedCount.value += 1;
  actionNotice.value = notice;

  const previousOrder = queueItems.value.map((item) => item.id);
  const oldIdx = previousOrder.indexOf(decidedId);

  await loadQueue();

  const remaining = queueItems.value.filter((item) => item.id !== decidedId);
  if (remaining.length > 0) {
    const nextCandidate =
      (oldIdx >= 0 ? remaining[Math.min(oldIdx, remaining.length - 1)] : remaining[0]) ??
      remaining[0]!;
    inFlightDetailId = nextCandidate.id;
    selectedId.value = nextCandidate.id;
    if (props.mode === 'item') {
      query.set({ id: nextCandidate.id });
    }
    await loadDetail(nextCandidate.id);
  } else if (props.mode === 'queue') {
    selectedId.value = '';
    detail.value = null;
  } else {
    // Keep decided detail visible on /review/item?id=... when queue is empty
    await loadDetail(decidedId);
  }
}

async function handleApproveDecision(input: ApproveInput): Promise<void> {
  const current = detail.value;
  if (!current || decisionPending.value) return;
  decisionPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    await ensureClaimedBeforeDecision(current);
    const res = await useApi().request(ROUTES.adminSubmissionApprove(current.submission.id), {
      method: 'POST',
      body: input,
      schema: approveResponseSchema,
    });
    const syncText =
      res.submission.gitSyncStatus === 'not_required'
        ? '仅发放贡献值（无需 Git 同步）'
        : '知识库检索已秒级更新，并已推入 Git 自动同步队列（启用自动同步时约 1 分钟内创建/更新同步批次）';
    await advanceAfterDecision(
      current.submission.id,
      `已通过「${current.submission.title}」（+${res.submission.awardedPoints ?? input.points} 贡献值 · ${syncText}）。`,
    );
  } catch (err) {
    actionError.value =
      err instanceof ApiError ? err.message : '执行审核通过操作失败，请稍后重试。';
  } finally {
    decisionPending.value = false;
  }
}

async function handleSupersedeDecision(input: SupersedeSubmissionInput): Promise<void> {
  const current = detail.value;
  if (!current || decisionPending.value) return;
  decisionPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    await useApi().request(ROUTES.adminSubmissionSupersede(current.submission.id), {
      method: 'POST',
      body: input,
      schema: supersedeSubmissionResponseSchema,
    });
    await advanceAfterDecision(
      current.submission.id,
      `已将退回工单「${current.submission.title}」标记由新单替代并关闭。`,
    );
  } catch (err) {
    actionError.value =
      err instanceof ApiError ? err.message : '标记替代并关闭工单失败，请稍后重试。';
  } finally {
    decisionPending.value = false;
  }
}

async function handleRequestChangesDecision(input: ReviewNoteInput): Promise<void> {
  const current = detail.value;
  if (!current || decisionPending.value) return;
  decisionPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    await ensureClaimedBeforeDecision(current);
    await useApi().request(ROUTES.adminSubmissionRequestChanges(current.submission.id), {
      method: 'POST',
      body: input,
      schema: reviewDecisionResponseSchema,
    });
    await advanceAfterDecision(
      current.submission.id,
      `已将「${current.submission.title}」退回修改，审核意见已通知投稿同学。`,
    );
  } catch (err) {
    actionError.value =
      err instanceof ApiError ? err.message : '执行退回修改操作失败，请稍后重试。';
  } finally {
    decisionPending.value = false;
  }
}

async function handleRejectDecision(input: ReviewNoteInput): Promise<void> {
  const current = detail.value;
  if (!current || decisionPending.value) return;
  decisionPending.value = true;
  actionError.value = '';
  actionNotice.value = '';

  try {
    await ensureClaimedBeforeDecision(current);
    await useApi().request(ROUTES.adminSubmissionReject(current.submission.id), {
      method: 'POST',
      body: input,
      schema: reviewDecisionResponseSchema,
    });
    await advanceAfterDecision(
      current.submission.id,
      `已驳回投稿「${current.submission.title}」。`,
    );
  } catch (err) {
    actionError.value = err instanceof ApiError ? err.message : '执行驳回操作失败，请稍后重试。';
  } finally {
    decisionPending.value = false;
  }
}

async function handleAddComment(explicitNote?: string): Promise<void> {
  const current = detail.value;
  if (!current || commentPending.value) return;
  const trimmed = (explicitNote ?? commentText.value).trim();
  if (!trimmed) {
    actionError.value = '请先输入内部审核备注内容。';
    return;
  }

  commentPending.value = true;
  actionError.value = '';

  try {
    const revisionNo = Math.max(1, current.submission.currentRevisionNo || 1);
    const res = await useApi().request(ROUTES.adminSubmissionComments(current.submission.id), {
      method: 'POST',
      body: {
        revisionNo,
        internalNote: trimmed,
      },
      schema: reviewCommentResponseSchema,
    });
    const nextIdx = current.history.length;
    detail.value = {
      ...current,
      history: [...current.history, res.review],
    };
    localInternalNotes.value = {
      ...localInternalNotes.value,
      [nextIdx]: res.review.internalNote,
    };
    commentText.value = '';
    if (activeDrawerAction.value === 'internalNote') {
      activeDrawerAction.value = null;
    }
    actionNotice.value = '已添加仅维护者可见的内部备注。';
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) commentCooldown.value = err.retryAfterSeconds;
      actionError.value = err.message;
    } else {
      actionError.value = '保存内部备注失败，请稍后重试。';
    }
  } finally {
    commentPending.value = false;
  }
}

function handleCommentKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void handleAddComment();
  }
}

function baseStateLabel(state: SubmissionDetail['baseState']): string {
  if (state === 'current') return '基准最新 (current)';
  if (state === 'mergeable') return '可自动三方合并 (mergeable)';
  if (state === 'conflict') return '存在版本冲突 (conflict)';
  return '';
}

function baseStateClass(state: SubmissionDetail['baseState']): string {
  if (state === 'current') return 'scs-tag--success';
  if (state === 'mergeable') return 'scs-tag--brand';
  if (state === 'conflict') return 'scs-tag--danger';
  return '';
}
</script>

<template>
  <ReviewShell
    :items="queueItems"
    :active-id="selectedId"
    :queue-state="queueState"
    :resolved-status="resolvedStatusFilter"
    :type-filter="typeFilter"
    :search-query="searchQuery"
    :active-tab="activeTab"
    :queue-loading="queueLoading"
    :queue-error="queueError"
    :has-more="Boolean(queueNextCursor)"
    :loading-more="queueLoadingMore"
    :counts="queueCounts"
    :reviewed-count="reviewedCount"
    :claims-pending-count="claimsPendingCount"
    :claims-reviewed-count="claimsReviewedCount"
    :navigation-mode="mode === 'queue' ? 'route' : 'query'"
    :return-to="returnToPath"
    @update:queue-state="handleScopeUpdate"
    @update:resolved-status="handleResolvedStatusUpdate"
    @update:type-filter="handleTypeUpdate"
    @update:search-query="searchQuery = $event"
    @update:active-tab="handleTabUpdate"
    @select="handleSelectTicket"
    @retry-queue="loadQueue"
    @load-more="loadMoreQueue"
  >
    <template #claims>
      <ClaimsReviewPanel
        v-if="isAdmin"
        :initial-pending-items="pendingClaimsSnapshot"
        :now-ms="nowTick"
        @pending-count-change="claimsPendingCount = $event"
        @decided="claimsReviewedCount += 1"
      />
    </template>
    <!-- Live Status / Action Feedback Banner -->
    <div v-if="actionNotice" role="status" class="scs-review-banner scs-review-banner--ok">
      <span>{{ actionNotice }}</span>
      <button
        type="button"
        class="scs-review-banner__close"
        aria-label="关闭提示"
        @click="actionNotice = ''"
      >
        ×
      </button>
    </div>
    <div v-if="actionError" role="alert" class="scs-review-banner scs-review-banner--err">
      <span>{{ actionError }}</span>
      <button
        type="button"
        class="scs-review-banner__close"
        aria-label="关闭错误提示"
        @click="actionError = ''"
      >
        ×
      </button>
    </div>

    <!-- Tab 2: Full Git Sync Queue Panel -->
    <SyncPanel v-if="activeTab === 'sync'" />

    <!-- Tab 1: Ticket Review Workspace -->
    <template v-else>
      <!-- Empty Queue + SyncPanel overview on /review/ when no tickets remain -->
      <div
        v-if="!selectedId && !queueLoading && queueItems.length === 0"
        class="scs-review-empty-wrap"
      >
        <StateBlock state="empty" :title="emptyWorkspaceTitle" :text="emptyWorkspaceText" />
        <SyncPanel />
      </div>

      <!-- Loading state -->
      <div v-else-if="detailLoading && !detail" class="scs-review-pad">
        <StateBlock state="loading" title="正在载入工单审阅内容与源码差异…" />
      </div>

      <!-- Error state -->
      <div v-else-if="detailError && !detail" class="scs-review-pad">
        <StateBlock
          :state="detailErrorState"
          title="无法加载该工单详情"
          :text="detailError"
          action-label="返回待审队列"
          action-href="/review/"
          @retry="loadDetail(selectedId)"
        />
      </div>

      <!-- Active Ticket Full Review Panel -->
      <article
        v-else-if="detail"
        class="scs-review-detail"
        :class="{ 'is-drawer-open': activeDrawerAction !== null }"
        :aria-labelledby="`scs-ticket-title-${uid}`"
      >
        <!-- 1. Top Ticket Metadata Header -->
        <div class="scs-review-head">
          <div class="scs-review-head__top">
            <div class="scs-review-head__badges">
              <span class="scs-mono scs-review-head__code">{{ ticketCode }}</span>

              <span class="scs-tag" :class="submissionStatusTagClass(detail.submission.status)">
                <span class="scs-status-dot" aria-hidden="true" />
                <span>{{ SUBMISSION_STATUS_LABELS[detail.submission.status] }}</span>
              </span>

              <span class="scs-tag" :class="submissionTypeTagClass(detail.submission.type)">
                {{ SUBMISSION_TYPE_LABELS[detail.submission.type] }}
              </span>

              <span
                v-if="channelBadge(detail.submission.submittedVia)"
                class="scs-tag scs-tag--indigo scs-mono"
                :title="channelBadge(detail.submission.submittedVia)!.hint"
              >
                {{ channelBadge(detail.submission.submittedVia)!.label }}
              </span>

              <span v-if="detail.submission.currentRevisionNo > 1" class="scs-tag scs-tabular">
                第 {{ detail.submission.currentRevisionNo }} 次提交
              </span>

              <span
                v-if="detail.submission.gitSyncStatus !== 'not_required'"
                class="scs-tag"
                :class="gitSyncStatusTagClass(detail.submission.gitSyncStatus)"
              >
                Git：{{ GIT_SYNC_STATUS_LABELS[detail.submission.gitSyncStatus] }}
              </span>

              <!-- Claim / Release Controls -->
              <span v-if="isSelfSubmission" class="scs-tag scs-tag--warning">
                本人投稿不可自审
              </span>
              <template v-else-if="isDecidable">
                <AsyncButton
                  v-if="!detail.claim"
                  type="button"
                  kind="secondary"
                  class="scs-review-head__claim-btn"
                  :pending="claimPending"
                  :cooldown="claimCooldown"
                  @click="handleClaim"
                >
                  认领工单
                </AsyncButton>

                <template v-else-if="detail.claim.isMine">
                  <span class="scs-tag scs-tag--brand scs-tabular">
                    已由我认领 · {{ claimCountdownLabel }}
                  </span>
                  <AsyncButton
                    type="button"
                    kind="secondary"
                    class="scs-review-head__claim-btn"
                    :pending="claimPending"
                    :cooldown="claimCooldown"
                    @click="handleRelease"
                  >
                    释放认领
                  </AsyncButton>
                </template>

                <template v-else>
                  <span class="scs-tag"> {{ detail.claim.reviewer }} 正在审阅 </span>
                  <AsyncButton
                    v-if="isAdmin"
                    type="button"
                    kind="secondary"
                    class="scs-review-head__claim-btn"
                    :pending="claimPending"
                    @click="handleRelease"
                  >
                    管理员释放认领
                  </AsyncButton>
                </template>
              </template>
            </div>

            <!-- Compact Attachment Safe Preview & Scan Entry (top-right, matching mockup!) -->
            <AttachmentList
              v-if="detail.submission.attachments.length > 0"
              :attachments="detail.submission.attachments"
              compact
              @rescanned="handleAttachmentRescanned"
            />
          </div>

          <h2 :id="`scs-ticket-title-${uid}`" class="scs-review-head__title">
            {{ detail.submission.title }}
          </h2>

          <div class="scs-review-head__meta">
            <span class="scs-review-head__author">
              <span class="scs-avatar scs-review-head__avatar" aria-hidden="true">
                {{ avatarInitial(detail.author.displayName) }}
              </span>
              <span>
                提交人：<strong>{{ detail.author.displayName }}</strong>
                <span class="scs-tabular">
                  （累计 {{ detail.author.totalPoints }} 分 · 已过审
                  {{ detail.author.approvedCount }} 次）
                </span>
              </span>
            </span>

            <span class="scs-review-head__dot" aria-hidden="true">·</span>

            <span>
              目标文件：
              <a
                v-if="detail.submission.pagePath"
                :href="withSiteBase(detail.submission.pagePath)"
                target="_blank"
                rel="noopener noreferrer"
                class="scs-mono scs-review-head__path-link"
              >
                {{ targetDocFile }}
              </a>
              <code v-else class="scs-mono">—</code>
            </span>

            <span class="scs-review-head__dot" aria-hidden="true">·</span>

            <span class="scs-tabular">
              {{ formatDateTime(detail.submission.submittedAt ?? detail.submission.updatedAt) }}
            </span>

            <span class="scs-review-head__dot" aria-hidden="true">·</span>

            <span>
              署名：{{ detail.submission.creditMode === 'anonymous' ? '匿名' : '公开署名' }}
            </span>

            <template v-if="courseMaterialComparison">
              <span class="scs-review-head__dot" aria-hidden="true">·</span>
              <span>授权：{{ courseMaterialComparison.basisLabel }}</span>
            </template>

            <template v-if="detail.submission.baseState">
              <span class="scs-review-head__dot" aria-hidden="true">·</span>
              <span class="scs-tag" :class="baseStateClass(detail.submission.baseState)">
                {{ baseStateLabel(detail.submission.baseState) }}
              </span>
            </template>
          </div>
        </div>

        <!-- 2. Main Scrollable Inspection Body -->
        <div class="scs-review-body">
          <!-- Risk & Privacy Warnings (phone_number, id_number, student_number, qq_group, privacy_boundary, av_not_configured) -->
          <div
            v-if="detail.warnings.length > 0"
            class="scs-review-warnings"
            role="region"
            aria-label="隐私与安全核验提醒"
          >
            <div
              v-for="(warn, wIdx) in detail.warnings"
              :key="`${warn.code}-${wIdx}`"
              class="scs-review-warning-item"
            >
              <span class="scs-tag scs-tag--warning">{{ WARNING_CODE_LABELS[warn.code] }}</span>
              <code class="scs-mono scs-review-warning-item__path">{{ warn.path }}</code>
              <span class="scs-review-warning-item__msg">{{ warn.message }}</span>
            </div>
          </div>

          <!-- Previous Revision Re-submission Notice -->
          <div v-if="detail.previousRevision" class="scs-review-rev-notice">
            <span class="scs-tag scs-tag--brand">修改重提</span>
            <span class="scs-tabular">
              投稿同学已根据上一轮（第
              {{ detail.previousRevision.revisionNo }} 版）审核意见修改后重新提交。
            </span>
          </div>

          <!-- Duplicate Alert: Same author also has other open changes_requested ticket(s) -->
          <div
            v-if="detail.authorOpenChangesRequested && detail.authorOpenChangesRequested.length > 0"
            class="scs-review-open-changes-notice"
            role="status"
          >
            <div class="scs-review-open-changes-notice__head">
              <span class="scs-tag scs-tag--warning">疑似新单替代退回单</span>
              <span>
                该投稿人还有
                <strong class="scs-tabular">{{ detail.authorOpenChangesRequested.length }}</strong>
                份未关闭的退回待修改工单（可能新建了当前工单而非原单重交，核实后可在旧单将其标记替代关闭）：
              </span>
            </div>
            <div class="scs-review-open-changes-notice__links">
              <a
                v-for="openItem in detail.authorOpenChangesRequested"
                :key="openItem.id"
                :href="withSiteBase(`/review/item?id=${encodeURIComponent(openItem.id)}`)"
                class="scs-review-open-changes-notice__link"
              >
                <span class="scs-mono">{{ formatTicketCode(openItem.id) }}</span>
                <span>《{{ openItem.title }}》（第 v{{ openItem.currentRevisionNo }} 版）→</span>
              </a>
            </div>
          </div>

          <!-- Layer 3: Read-only AI Prereview Checklist Card -->
          <AiPrereviewCard
            v-if="detail.aiPrereview"
            :submission-id="detail.submission.id"
            :revision-no="detail.submission.currentRevisionNo"
            :ai-prereview="detail.aiPrereview"
            @updated="handleAiPrereviewUpdated"
          />

          <!-- ===============================================================
               Case A: diff.kind === 'markdown' (page_revision)
               =============================================================== -->
          <template v-if="detail.diff.kind === 'markdown'">
            <div class="scs-review-summary-box">
              <div class="scs-review-summary-box__row">
                <div class="scs-review-summary-box__item">
                  <span class="scs-review-summary-box__k">修改说明</span>
                  <span class="scs-review-summary-box__v">{{
                    payloadRecord.summary ?? detail.submission.title
                  }}</span>
                </div>
                <div v-if="payloadRecord.anchor" class="scs-review-summary-box__item">
                  <span class="scs-review-summary-box__k">所在小节</span>
                  <code class="scs-mono scs-review-summary-box__v"
                    >#{{ payloadRecord.anchor }}</code
                  >
                </div>
                <div
                  v-if="detail.submission.baseState === 'conflict'"
                  class="scs-review-summary-box__toggle"
                >
                  <button
                    type="button"
                    class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
                    @click="compareAgainstBase = !compareAgainstBase"
                  >
                    {{
                      compareAgainstBase
                        ? '切换对比：当前线上最新版 (main)'
                        : '切换对比：投稿时原始基准 (base)'
                    }}
                  </button>
                </div>
              </div>

              <div v-if="payloadRecord.reason" class="scs-review-summary-box__item">
                <span class="scs-review-summary-box__k">修改依据</span>
                <span class="scs-review-summary-box__v">{{ payloadRecord.reason }}</span>
              </div>

              <div v-if="sourceUrlsList.length > 0" class="scs-review-summary-box__item">
                <span class="scs-review-summary-box__k">核验来源</span>
                <div class="scs-review-links">
                  <a
                    v-for="url in sourceUrlsList"
                    :key="url"
                    :href="url"
                    target="_blank"
                    rel="noopener noreferrer"
                    class="scs-mono scs-review-ext-link"
                  >
                    {{ url }}
                  </a>
                </div>
              </div>

              <div v-if="payloadRecord.note" class="scs-review-summary-box__item">
                <span class="scs-review-summary-box__k">给审核员说明</span>
                <span class="scs-review-summary-box__v">{{ payloadRecord.note }}</span>
              </div>
            </div>

            <DiffView
              mode="auto"
              :before="markdownBeforeText"
              :after="detail.diff.after"
              :before-title="markdownBeforeTitle"
              :after-title="afterColTitle"
              :meta-rows="markdownMetaRows"
              label="词条修订正文左右对比"
            />
          </template>

          <!-- ===============================================================
               Case B: diff.kind === 'quote' (quick_fix)
               =============================================================== -->
          <template v-else-if="detail.diff.kind === 'quote'">
            <div class="scs-review-summary-box">
              <div class="scs-review-summary-box__row">
                <div class="scs-review-summary-box__item">
                  <span class="scs-review-summary-box__k">源文匹配检测</span>
                  <span
                    class="scs-tag scs-tabular"
                    :class="detail.diff.matchCount === 1 ? 'scs-tag--success' : 'scs-tag--warning'"
                  >
                    {{
                      detail.diff.matchCount === 1
                        ? '源文唯一匹配（1 处）'
                        : `源文匹配 ${detail.diff.matchCount} 处（需手动定位或勾选已修复）`
                    }}
                  </span>
                </div>

                <div v-if="payloadRecord.anchor" class="scs-review-summary-box__item">
                  <span class="scs-review-summary-box__k">所在小节</span>
                  <code class="scs-mono">#{{ payloadRecord.anchor }}</code>
                </div>
              </div>

              <div v-if="payloadRecord.comment" class="scs-review-summary-box__item">
                <span class="scs-review-summary-box__k">纠错说明</span>
                <span class="scs-review-summary-box__v">{{ payloadRecord.comment }}</span>
              </div>

              <div
                v-if="
                  typeof payloadRecord.referenceUrl === 'string' &&
                  isExternalHttpHref(payloadRecord.referenceUrl)
                "
                class="scs-review-summary-box__item"
              >
                <span class="scs-review-summary-box__k">参考依据链接</span>
                <a
                  :href="payloadRecord.referenceUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="scs-mono scs-review-ext-link"
                >
                  {{ payloadRecord.referenceUrl }}
                </a>
              </div>

              <div v-if="payloadRecord.note" class="scs-review-summary-box__item">
                <span class="scs-review-summary-box__k">给审核员说明</span>
                <span class="scs-review-summary-box__v">{{ payloadRecord.note }}</span>
              </div>
            </div>

            <DiffView
              mode="auto"
              :before="detail.diff.before"
              :after="detail.diff.after"
              before-title="当前线上版本 (main)"
              :after-title="afterColTitle"
              :meta-rows="quoteMetaRows"
              label="快速纠错片段对比"
            />
          </template>

          <!-- ===============================================================
               Case C1: diff.kind === 'none' & course_material
               (50%/50% DiffView + structured authorization & files verification)
               =============================================================== -->
          <template v-else-if="courseMaterialComparison">
            <DiffView
              mode="auto"
              :before="courseMaterialComparison.beforeText"
              :after="courseMaterialComparison.afterText"
              before-title="当前线上版本 (main)"
              :after-title="afterColTitle"
              :meta-rows="courseMaterialComparison.metaRows"
              label="课程资料目录变更预览对比"
            />

            <div class="scs-review-compare-grid">
              <section class="scs-review-compare-col" aria-label="资料结构化字段摘要">
                <div class="scs-review-compare-col__head">资料字段与附件清单核对</div>
                <dl class="scs-review-dl">
                  <div class="scs-review-dl__row">
                    <dt>课程标识</dt>
                    <dd class="scs-mono">
                      {{ courseMaterialComparison.courseTitle }} ({{
                        courseMaterialComparison.courseKey
                      }})
                    </dd>
                  </div>
                  <div class="scs-review-dl__row">
                    <dt>资料分类</dt>
                    <dd>{{ courseMaterialComparison.categoryTitle }}</dd>
                  </div>
                  <div class="scs-review-dl__row">
                    <dt>所属学期</dt>
                    <dd class="scs-mono">{{ courseMaterialComparison.semester || '未指定' }}</dd>
                  </div>
                  <div class="scs-review-dl__row">
                    <dt>资料说明</dt>
                    <dd>{{ courseMaterialComparison.description || '—' }}</dd>
                  </div>
                  <div
                    v-if="courseMaterialComparison.payloadFiles.length > 0"
                    class="scs-review-dl__row"
                  >
                    <dt>申报文件</dt>
                    <dd>
                      <ul class="scs-review-inline-list" role="list">
                        <li
                          v-for="(pf, pfIdx) in courseMaterialComparison.payloadFiles"
                          :key="pf.attachmentId ?? pfIdx"
                        >
                          <span>{{ pf.title ?? '未命名文件' }}</span>
                          <span v-if="pf.role" class="scs-tag">{{ pf.role }}</span>
                        </li>
                      </ul>
                    </dd>
                  </div>
                </dl>
              </section>

              <section
                class="scs-review-compare-col scs-review-compare-col--after"
                aria-label="授权依据与审核说明"
              >
                <div class="scs-review-compare-col__head is-accent">
                  版权授权声明与内部核验依据（仅供审核）
                </div>
                <dl class="scs-review-dl">
                  <div class="scs-review-dl__row">
                    <dt>授权方式</dt>
                    <dd>{{ courseMaterialComparison.basisLabel }}</dd>
                  </div>
                  <div class="scs-review-dl__row">
                    <dt>授权说明</dt>
                    <dd>{{ courseMaterialComparison.statement || '—' }}</dd>
                  </div>
                  <div v-if="courseMaterialComparison.sourceName" class="scs-review-dl__row">
                    <dt>公开来源名称</dt>
                    <dd>{{ courseMaterialComparison.sourceName }}</dd>
                  </div>
                  <div
                    v-if="
                      courseMaterialComparison.sourceUrl &&
                      isExternalHttpHref(courseMaterialComparison.sourceUrl)
                    "
                    class="scs-review-dl__row"
                  >
                    <dt>公开来源链接</dt>
                    <dd>
                      <a
                        :href="courseMaterialComparison.sourceUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="scs-mono scs-review-ext-link"
                      >
                        {{ courseMaterialComparison.sourceUrl }}
                      </a>
                    </dd>
                  </div>
                  <div v-if="payloadRecord.note" class="scs-review-dl__row">
                    <dt>投稿人备注</dt>
                    <dd>{{ payloadRecord.note }}</dd>
                  </div>
                </dl>
              </section>
            </div>
          </template>

          <!-- ===============================================================
               Case C2: diff.kind === 'none' & event_entry / faq_guide
               (Strictly aligned 50% / 50% side-by-side comparison)
               =============================================================== -->
          <template v-else>
            <div class="scs-review-compare-grid">
              <!-- Left 50%: Current Online Target & Structured Verification Fields -->
              <section class="scs-review-compare-col" aria-label="目标栏目与结构化核验字段">
                <div class="scs-review-compare-col__head">
                  当前线上栏目概况 &amp; 结构化字段核验
                </div>

                <dl class="scs-review-dl">
                  <div class="scs-review-dl__row">
                    <dt>目标写入文件</dt>
                    <dd class="scs-mono">{{ targetDocFile }}</dd>
                  </div>

                  <!-- event_entry fields -->
                  <template v-if="eventSummary">
                    <div class="scs-review-dl__row">
                      <dt>主办方</dt>
                      <dd>{{ eventSummary.organizer }}</dd>
                    </div>
                    <div class="scs-review-dl__row">
                      <dt>一句话简介</dt>
                      <dd>{{ eventSummary.description }}</dd>
                    </div>
                    <div v-if="eventSummary.kind" class="scs-review-dl__row">
                      <dt>活动类型 / 方向</dt>
                      <dd>
                        {{ eventSummary.kind }} · {{ eventSummary.topic }} ·
                        {{ eventSummary.scopeLabel }}
                        <span v-if="eventSummary.beginner" class="scs-tag scs-tag--success">
                          适合新手
                        </span>
                      </dd>
                    </div>
                    <div class="scs-review-dl__row">
                      <dt>赛程时间安排</dt>
                      <dd>{{ eventSummary.schedule }}</dd>
                    </div>
                    <div v-if="eventSummary.officialUrl" class="scs-review-dl__row">
                      <dt>官方网站</dt>
                      <dd>
                        <a
                          :href="eventSummary.officialUrl"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="scs-mono scs-review-ext-link"
                        >
                          {{ eventSummary.officialUrl }}
                        </a>
                      </dd>
                    </div>
                    <div v-if="eventSummary.overview" class="scs-review-dl__row">
                      <dt>四要素概览</dt>
                      <dd class="scs-review-overview-mini">
                        <div>形式：{{ eventSummary.overview.format }}</div>
                        <div>考察：{{ eventSummary.overview.focus }}</div>
                        <div>准备：{{ eventSummary.overview.preparation }}</div>
                        <div>成果：{{ eventSummary.overview.deliverable }}</div>
                      </dd>
                    </div>
                    <div v-if="eventSummary.references.length > 0" class="scs-review-dl__row">
                      <dt>参考资料名称</dt>
                      <dd>
                        <ul class="scs-review-inline-list" role="list">
                          <li v-for="(refName, rIdx) in eventSummary.references" :key="rIdx">
                            {{ refName }}
                          </li>
                        </ul>
                      </dd>
                    </div>
                    <div v-if="sourceUrlsList.length > 0" class="scs-review-dl__row">
                      <dt>核验链接（仅审核）</dt>
                      <dd class="scs-review-links">
                        <a
                          v-for="url in sourceUrlsList"
                          :key="url"
                          :href="url"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="scs-mono scs-review-ext-link"
                        >
                          {{ url }}
                        </a>
                      </dd>
                    </div>
                  </template>

                  <!-- faq_guide fields -->
                  <template v-else-if="detail.submission.type === 'faq_guide'">
                    <div class="scs-review-dl__row">
                      <dt>内容形态</dt>
                      <dd>
                        {{
                          payloadRecord.kind === 'guide'
                            ? '新建独立导学指南页 (guide)'
                            : '追加常见问答条目 (faq)'
                        }}
                      </dd>
                    </div>
                    <div class="scs-review-dl__row">
                      <dt>目标栏目</dt>
                      <dd class="scs-mono">
                        {{
                          payloadRecord.kind === 'guide'
                            ? (GUIDE_SECTION_LABELS[String(payloadRecord.section ?? '')] ??
                              payloadRecord.section)
                            : payloadRecord.target
                        }}
                      </dd>
                    </div>
                    <div v-if="payloadRecord.description" class="scs-review-dl__row">
                      <dt>页面导语</dt>
                      <dd>{{ payloadRecord.description }}</dd>
                    </div>
                    <div v-if="Array.isArray(payloadRecord.audience)" class="scs-review-dl__row">
                      <dt>适用读者</dt>
                      <dd>{{ payloadRecord.audience.join('、') }}</dd>
                    </div>
                    <div class="scs-review-dl__row">
                      <dt>来源性质</dt>
                      <dd>
                        {{
                          payloadRecord.sourceType === 'official'
                            ? '官方公开文件 / 通知依据'
                            : '学生实践经验总结'
                        }}
                      </dd>
                    </div>
                    <div v-if="faqSourcesList.length > 0" class="scs-review-dl__row">
                      <dt>引用来源</dt>
                      <dd class="scs-review-links">
                        <a
                          v-for="(src, sIdx) in faqSourcesList"
                          :key="`${src.url}-${sIdx}`"
                          :href="src.url"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="scs-review-ext-link"
                        >
                          {{ src.name }}（<span class="scs-mono">{{ src.url }}</span
                          >）
                        </a>
                      </dd>
                    </div>
                  </template>

                  <div v-if="payloadRecord.note" class="scs-review-dl__row">
                    <dt>给审核员说明</dt>
                    <dd>{{ payloadRecord.note }}</dd>
                  </div>
                </dl>
              </section>

              <!-- Right 50%: Proposed Markdown Preview / Source -->
              <section
                class="scs-review-compare-col scs-review-compare-col--after"
                aria-label="用户提交新增正文预览"
              >
                <div
                  class="scs-review-compare-col__head is-accent scs-review-compare-col__head-bar"
                >
                  <span>{{ afterColTitle }}</span>
                  <button
                    type="button"
                    class="scs-btn scs-btn--secondary scs-decision-form__mini-btn"
                    @click="previewRawMarkdown = !previewRawMarkdown"
                  >
                    {{ previewRawMarkdown ? '切换安全渲染预览' : '查看 Markdown 源码' }}
                  </button>
                </div>

                <pre
                  v-if="previewRawMarkdown"
                  class="scs-review-md-raw scs-mono"
                  tabindex="0"
                  role="region"
                  aria-label="投稿 Markdown 源码"
                ><code>{{ structuredMarkdownSource }}</code></pre>

                <!-- Safe Markdown output generated strictly by createSafeMarkdownRenderer (html: false, images disabled) -->
                <!-- eslint-disable-next-line vue/no-v-html -->
                <div v-else class="scs-review-md-preview" v-html="renderedSafeHtml" />
              </section>
            </div>
          </template>

          <!-- Full Attachment Inspection Section (when multiple files or archive metrics exist) -->
          <section
            v-if="detail.submission.attachments.length > 0"
            class="scs-review-section"
            aria-label="附件安全扫描核验区"
          >
            <h3 class="scs-review-section__title">
              附件清单与云端安全扫描（{{ detail.submission.attachments.length }}）
            </h3>
            <AttachmentList
              :attachments="detail.submission.attachments"
              @rescanned="handleAttachmentRescanned"
            />
          </section>

          <!-- 3. Review History & Internal Notes Section -->
          <section class="scs-review-section" aria-label="审核记录与内部备注">
            <h3 class="scs-review-section__title">
              审核历史与维护组内部备注（{{ detail.history.length }}）
            </h3>

            <p v-if="detail.history.length === 0" class="scs-review-history__empty">
              暂无历史审核记录，可添加仅维护组内部可见的核验备注。
            </p>

            <ol v-else class="scs-review-history" role="list">
              <li
                v-for="(entry, hIdx) in detail.history"
                :key="`${entry.createdAt}-${hIdx}`"
                class="scs-review-history__item"
              >
                <div class="scs-review-history__top">
                  <span class="scs-tag">{{ REVIEW_ACTION_LABELS[entry.action] }}</span>
                  <strong>{{ entry.reviewer }}</strong>
                  <span class="scs-tabular scs-review-history__meta">
                    第 {{ entry.revisionNo }} 版 · {{ formatDateTime(entry.createdAt) }}
                  </span>
                </div>
                <div v-if="entry.noteToAuthor" class="scs-review-history__note">
                  <span class="scs-review-history__note-label">致投稿人：</span>
                  <p class="scs-review-history__note-body">{{ entry.noteToAuthor }}</p>
                </div>
                <div
                  v-if="entry.internalNote || localInternalNotes[hIdx]"
                  class="scs-review-history__note is-internal"
                >
                  <span class="scs-review-history__note-label">内部备注：</span>
                  <p class="scs-review-history__note-body">
                    {{ entry.internalNote ?? localInternalNotes[hIdx] }}
                  </p>
                </div>
              </li>
            </ol>

            <form class="scs-review-comment-form" novalidate @submit.prevent="handleAddComment()">
              <label :for="commentInputId" class="scs-review-comment-form__label">
                添加内部备注（仅维护者可见，不会发送给投稿人）
              </label>
              <div class="scs-review-comment-form__row">
                <textarea
                  :id="commentInputId"
                  v-model="commentText"
                  rows="3"
                  maxlength="2000"
                  class="scs-textarea scs-review-comment-form__input"
                  placeholder="记录来源核验情况、版权核实细节或交接备注（支持换行分点，Ctrl/Cmd + Enter 提交）"
                  @keydown="handleCommentKeydown"
                />
                <AsyncButton
                  type="submit"
                  kind="secondary"
                  :pending="commentPending"
                  :cooldown="commentCooldown"
                >
                  保存内部备注
                </AsyncButton>
              </div>
            </form>
          </section>
        </div>

        <!-- 4. Sticky Bottom Reviewer Footer: Visible MCP Touch Hint (§4.5) + Slim Action Bar & Side Drawer -->
        <div class="scs-review-sticky-foot">
          <div
            v-if="detail.submission.submittedVia === 'mcp'"
            class="scs-review-mcp-hint"
            role="note"
          >
            <span class="scs-tag scs-tag--indigo scs-mono">[MCP]</span>
            <span>经 AI 助手提交或修改，请重点核对事实与来源</span>
          </div>

          <DecisionForm
            v-model:active-action="activeDrawerAction"
            v-model:internal-comment="commentText"
            :submission="detail"
            :pending="decisionPending"
            :comment-pending="commentPending"
            :comment-cooldown="commentCooldown"
            :submit-error="actionError"
            @approve="handleApproveDecision"
            @request-changes="handleRequestChangesDecision"
            @reject="handleRejectDecision"
            @supersede="handleSupersedeDecision"
            @add-comment="handleAddComment"
            @clear-error="actionError = ''"
          />
        </div>
      </article>
    </template>
  </ReviewShell>
</template>

<style>
.scs-review-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--scs-line);
  border-radius: 0px !important;
  font-size: 13px;
  font-weight: 530;
}

.scs-review-banner--ok {
  background: var(--scs-success-bg);
  border-bottom-color: var(--scs-success-border);
  color: var(--scs-success-text);
}

.scs-review-banner--err {
  background: var(--scs-danger-bg);
  border-bottom-color: var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-review-open-changes-notice {
  padding: 10px 14px;
  border: 1px solid var(--scs-warning-border);
  border-radius: 4px;
  background: var(--scs-warning-bg);
  color: var(--scs-text-primary);
  font-size: 13px;
  line-height: 1.55;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-open-changes-notice__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-review-open-changes-notice__links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
}

.scs-review-open-changes-notice__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  color: var(--scs-brand) !important;
  text-decoration: none !important;
}

.scs-review-open-changes-notice__link:hover {
  text-decoration: underline !important;
}

.scs-review-banner__close {
  border: 0;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  padding: 2px 6px;
  cursor: pointer;
}

.scs-review-pad {
  padding: 20px;
}

.scs-review-empty-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-review-empty-wrap > .scs-state-block {
  margin: 18px 20px 0;
  box-shadow: none;
}

.scs-review-detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* Top Ticket Metadata Header */
.scs-review-head {
  padding: 14px 20px;
  border-bottom: 1px solid var(--scs-line);
  background: var(--scs-bg-page);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-review-head__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.scs-review-head__badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.scs-review-head__code {
  font-size: 13px;
  font-weight: 600;
  color: var(--scs-text-secondary);
}

.scs-admin-console .scs-review-head__claim-btn {
  min-height: 28px !important;
  padding: 2px 10px !important;
  font-size: 12px !important;
}

.scs-review-head__title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 20px !important;
  font-weight: 650 !important;
  line-height: 1.32 !important;
  color: var(--scs-text-primary) !important;
  letter-spacing: -0.015em !important;
}

.scs-review-head__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-size: 12.5px;
  color: var(--scs-text-secondary);
  line-height: 1.5;
}

.scs-review-head__author {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.scs-review-head__avatar {
  width: 20px;
  height: 20px;
  font-size: 10.5px;
}

.scs-review-head__dot {
  color: var(--scs-text-subtle);
}

.scs-review-head__path-link {
  color: var(--scs-brand) !important;
  text-decoration: none !important;
}

.scs-review-head__path-link:hover {
  text-decoration: underline !important;
}

/* Main Body */
.scs-review-body {
  padding: 16px 20px 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  flex: 1;
  min-width: 0;
}

/* Privacy & Security Warnings */
.scs-review-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-warning-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--scs-warning-border);
  border-radius: 2px !important;
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text);
  font-size: 12.5px;
  line-height: 1.45;
}

.scs-review-warning-item__path {
  font-size: 12px;
  padding: 1px 5px;
  background: color-mix(in srgb, var(--scs-warning-border) 15%, transparent);
}

.scs-review-warning-item__msg {
  font-weight: 550;
}

.scs-review-rev-notice {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 2px !important;
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
  font-size: 12.5px;
}

/* Structured Summary Box above DiffView */
.scs-review-summary-box {
  padding: 10px 12px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
}

.scs-review-summary-box__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
}

.scs-review-summary-box__item {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.scs-review-summary-box__k {
  color: var(--scs-text-subtle);
  font-weight: 600;
  white-space: nowrap;
}

.scs-review-summary-box__v {
  color: var(--scs-text-primary);
  overflow-wrap: anywhere;
}

.scs-review-links {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.scs-review-ext-link {
  color: var(--scs-brand) !important;
  font-size: 12px;
  text-decoration: underline;
  text-underline-offset: 2px;
  overflow-wrap: anywhere;
}

/* 50% / 50% Strictly Aligned Side-by-Side Structured Comparison Grid */
.scs-review-compare-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: stretch;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-page);
  overflow: hidden;
}

.scs-review-compare-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.scs-review-compare-col + .scs-review-compare-col {
  border-left: 1px solid var(--scs-line);
}

.scs-review-compare-col__head {
  padding: 9px 12px;
  background: var(--scs-bg-soft);
  border-bottom: 1px solid var(--scs-line);
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
}

.scs-review-compare-col__head.is-accent {
  background: var(--scs-brand-soft);
  color: var(--scs-info-text);
}

.scs-review-compare-col__head-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-review-dl {
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
}

.scs-review-dl__row {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: 10px;
  padding: 8px 12px;
  font-size: 12.5px;
  line-height: 1.55;
}

.scs-review-dl__row + .scs-review-dl__row {
  border-top: 1px solid var(--scs-line);
}

.scs-review-dl__row dt {
  margin: 0;
  color: var(--scs-text-subtle);
  font-weight: 600;
}

.scs-review-dl__row dd {
  margin: 0;
  color: var(--scs-text-primary);
  min-width: 0;
  overflow-wrap: anywhere;
}

.scs-review-inline-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: grid;
  gap: 4px;
}

.scs-review-inline-list li {
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-review-inline-list li::marker {
  content: '';
}

.scs-review-overview-mini {
  display: grid;
  gap: 3px;
}

.scs-review-md-raw {
  margin: 0 !important;
  padding: 12px !important;
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  flex: 1;
}

.scs-review-md-preview {
  padding: 12px 14px;
  font-size: 13.5px;
  line-height: 1.68;
  color: var(--scs-text-primary);
  overflow-wrap: anywhere;
  flex: 1;
}

.scs-review-md-preview :is(h1, h2, h3, h4) {
  margin: 12px 0 6px !important;
  font-size: 15px !important;
  font-weight: 640 !important;
  line-height: 1.4 !important;
}

.scs-review-md-preview :is(h1, h2, h3, h4):first-child {
  margin-top: 0 !important;
}

.scs-review-md-preview :is(p, ul, ol) {
  margin: 6px 0 !important;
}

/* History & Internal Notes */
.scs-review-section {
  padding-top: 12px;
  border-top: 1px solid var(--scs-line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-review-section__title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 13.5px !important;
  font-weight: 640 !important;
  line-height: 1.4 !important;
  color: var(--scs-text-primary) !important;
}

.scs-review-history__empty {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 12.5px !important;
}

.scs-review-history {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-history__item {
  margin: 0 !important;
  padding: 8px 12px !important;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  font-size: 12.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.scs-review-history__item::marker {
  content: '';
}

.scs-review-history__top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-review-history__meta {
  color: var(--scs-text-subtle);
  font-size: 12px;
}

.scs-review-history__note {
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--scs-text-primary);
  font-size: 12.5px;
  line-height: 1.55;
}

.scs-review-history__note-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--scs-text-secondary);
}

.scs-review-history__note-body {
  margin: 0 !important;
  color: inherit !important;
  font-size: 12.5px !important;
  line-height: 1.6 !important;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.scs-review-history__note.is-internal .scs-review-history__note-label,
.scs-review-history__note.is-internal .scs-review-history__note-body {
  color: var(--scs-info-text) !important;
}

.scs-review-comment-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-review-comment-form__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--scs-text-secondary);
}

.scs-review-comment-form__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
}

.scs-review-comment-form__input {
  height: auto;
  field-sizing: content;
  min-height: 76px;
  min-block-size: 3lh;
  max-block-size: 12lh;
  resize: vertical;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.scs-review-sticky-foot {
  margin-top: auto;
  position: sticky;
  bottom: 0;
  z-index: 20;
}

@media (min-width: 1180px) {
  .scs-review-detail.is-drawer-open {
    padding-inline-end: min(440px, 42vw);
  }

  .scs-review-detail.is-drawer-open .scs-decision-form__bar-hint {
    display: none;
  }
}

@media (min-width: 1180px) and (max-width: 1520px) {
  .scs-review-detail.is-drawer-open .scs-diff--auto .scs-diff__split-head,
  .scs-review-detail.is-drawer-open .scs-diff--auto .scs-diff__split-body {
    display: none;
  }

  .scs-review-detail.is-drawer-open .scs-diff--auto .scs-diff__unified-head,
  .scs-review-detail.is-drawer-open .scs-diff--auto .scs-diff__unified-body {
    display: block;
  }

  .scs-review-detail.is-drawer-open .scs-review-compare-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-review-detail.is-drawer-open .scs-review-compare-col + .scs-review-compare-col {
    border-left: 0;
    border-top: 1px solid var(--scs-line);
  }
}

.scs-review-mcp-hint {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--scs-indigo-border);
  border-radius: 0px !important;
  background: var(--scs-indigo-bg);
  color: var(--scs-indigo-text);
  font-size: 12.5px;
  font-weight: 560;
  line-height: 1.45;
}

@media (max-width: 760px) {
  .scs-review-head,
  .scs-review-body {
    padding-inline: 12px;
  }

  .scs-review-compare-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-review-compare-col + .scs-review-compare-col {
    border-left: 0;
    border-top: 1px solid var(--scs-line);
  }

  .scs-review-dl__row {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }

  .scs-review-comment-form__row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
