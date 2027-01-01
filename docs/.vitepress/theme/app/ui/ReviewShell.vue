<script lang="ts">
import type { GitSyncJob, QueueItem } from '@scswiki/shared/contracts/admin';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import { channelBadge, type ChannelBadge } from '../../api/tokens';

export type QueueScope = 'available' | 'mine' | 'all' | 'changes_requested' | 'resolved';
export type ResolvedStatusFilter = '' | 'approved' | 'rejected' | 'withdrawn';
export type ReviewConsoleTab = 'tickets' | 'sync' | 'claims';

export type QueueCounts = {
  available: number;
  mine: number;
  all: number; // Strictly pendingTotal (submitted + in_review)
  changesRequested?: number;
  resolved?: number;
};

export const SUBMISSION_TYPE_LABELS: Record<SubmissionType, string> = {
  course_material: '补充课程资料',
  page_revision: '修订现有词条',
  quick_fix: '快速纠错',
  event_entry: '竞赛与活动',
  faq_guide: '补充问答/指南',
};

export { channelBadge, type ChannelBadge };

export const SUBMISSION_STATUS_LABELS: Record<SubmissionDetail['status'], string> = {
  draft: '草稿',
  submitted: '待审核',
  in_review: '审核中',
  changes_requested: '待修改',
  approved: '已通过',
  rejected: '未通过',
  withdrawn: '已撤回',
};

export const GIT_SYNC_STATUS_LABELS: Record<GitSyncJob['status'], string> = {
  not_required: '无需同步',
  pending: '等待发布',
  syncing: '正在发布',
  pr_open: '发布检查中',
  synced: '已发布',
  failed_retryable: '发布遇到问题，将自动重试',
  failed_terminal: '发布失败，维护组正在处理',
};

export function submissionTypeTagClass(type: SubmissionType): string {
  switch (type) {
    case 'course_material':
      return 'scs-admin-type--material';
    case 'page_revision':
      return 'scs-admin-type--revision';
    case 'quick_fix':
      return 'scs-admin-type--fix';
    case 'event_entry':
      return 'scs-admin-type--event';
    case 'faq_guide':
      return 'scs-admin-type--faq';
  }
}

export function submissionStatusTagClass(status: SubmissionDetail['status']): string {
  switch (status) {
    case 'approved':
      return 'scs-tag--success';
    case 'in_review':
      return 'scs-tag--brand';
    case 'rejected':
      return 'scs-tag--danger';
    case 'submitted':
    case 'changes_requested':
      return 'scs-tag--warning';
    default:
      return '';
  }
}

export function gitSyncStatusTagClass(status: GitSyncJob['status']): string {
  switch (status) {
    case 'synced':
      return 'scs-tag--success';
    case 'syncing':
    case 'pr_open':
      return 'scs-tag--brand';
    case 'pending':
      return 'scs-tag--warning';
    case 'failed_retryable':
    case 'failed_terminal':
      return 'scs-tag--danger';
    default:
      return '';
  }
}

export function formatTicketCode(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  const suffix = clean.slice(-6) || '000000';
  return `#SUB-${suffix}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function toShanghaiParts(ms: number): {
  year: number;
  month: string;
  day: string;
  hour: string;
  minute: string;
  daySerial: number;
} {
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  const year = shifted.getUTCFullYear();
  const monthNum = shifted.getUTCMonth() + 1;
  const dayNum = shifted.getUTCDate();
  const hourNum = shifted.getUTCHours();
  const minNum = shifted.getUTCMinutes();
  return {
    year,
    month: String(monthNum).padStart(2, '0'),
    day: String(dayNum).padStart(2, '0'),
    hour: String(hourNum).padStart(2, '0'),
    minute: String(minNum).padStart(2, '0'),
    daySerial: Math.floor((ms + 8 * 60 * 60 * 1000) / 86_400_000),
  };
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const p = toShanghaiParts(ms);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;

  const diffSec = Math.floor((nowMs - ms) / 1000);
  if (diffSec >= -300 && diffSec < 60) {
    return '刚刚';
  }
  if (diffSec >= 60 && diffSec < 3600) {
    return `${Math.floor(diffSec / 60)} 分钟前`;
  }
  if (diffSec >= 3600 && diffSec < 86_400) {
    return `${Math.floor(diffSec / 3600)} 小时前`;
  }

  const target = toShanghaiParts(ms);
  const current = toShanghaiParts(nowMs);
  const dayDiff = current.daySerial - target.daySerial;

  if (dayDiff === 1) {
    return `昨天 ${target.hour}:${target.minute}`;
  }
  if (dayDiff > 1 && dayDiff <= 6) {
    return `${dayDiff} 天前`;
  }
  if (target.year === current.year) {
    return `${target.month}-${target.day} ${target.hour}:${target.minute}`;
  }
  return `${target.year}-${target.month}-${target.day}`;
}

export function avatarInitial(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) return '维';
  return [...trimmed][0] ?? '维';
}
</script>

<script setup lang="ts">
import { computed, h, onMounted, ref, useId, type FunctionalComponent } from 'vue';
import { submissionTypes } from '@scswiki/shared/enums';
import { apiAvailable, withSiteBase } from '../../api/base';
import { useSession } from '../composables/useSession';
import StateBlock from './StateBlock.vue';

const NativeSearch: FunctionalComponent = (_, { attrs, slots }) =>
  h('search', attrs, slots.default ? slots.default() : undefined);

const props = withDefaults(
  defineProps<{
    items?: QueueItem[];
    activeId?: string;
    queueState?: QueueScope;
    resolvedStatus?: ResolvedStatusFilter;
    typeFilter?: SubmissionType | '';
    searchQuery?: string;
    activeTab?: ReviewConsoleTab;
    queueLoading?: boolean;
    queueError?: string;
    hasMore?: boolean;
    loadingMore?: boolean;
    counts?: Partial<QueueCounts>;
    reviewedCount?: number;
    claimsPendingCount?: number;
    claimsReviewedCount?: number;
    navigationMode?: 'route' | 'query';
    returnTo?: string;
  }>(),
  {
    items: () => [],
    activeId: '',
    queueState: 'available',
    resolvedStatus: '',
    typeFilter: '',
    searchQuery: '',
    activeTab: 'tickets',
    queueLoading: false,
    queueError: '',
    hasMore: false,
    loadingMore: false,
    counts: () => ({}),
    reviewedCount: 0,
    claimsPendingCount: 0,
    claimsReviewedCount: 0,
    navigationMode: 'query',
    returnTo: '/review/',
  },
);

const emit = defineEmits<{
  'update:queueState': [scope: QueueScope];
  'update:resolvedStatus': [status: ResolvedStatusFilter];
  'update:typeFilter': [type: SubmissionType | ''];
  'update:searchQuery': [query: string];
  'update:activeTab': [tab: ReviewConsoleTab];
  select: [id: string];
  retryQueue: [];
  loadMore: [];
}>();

const session = useSession();
const uid = useId();
const typeSelectId = `scs-review-type-${uid}`;
const searchInputId = `scs-review-search-${uid}`;

const rootEl = ref<HTMLDivElement | null>(null);
const hasParentMain = ref(false);

onMounted(() => {
  hasParentMain.value = Boolean(rootEl.value?.parentElement?.closest('main'));
  if (apiAvailable) {
    void session.ensure();
  }
});

const isAuthorized = computed(
  () =>
    apiAvailable &&
    session.status.value === 'authenticated' &&
    Boolean(session.user.value) &&
    session.isReviewer.value,
);

const isAdmin = computed(() => session.user.value?.role === 'admin');
const isReviewOnly = computed(() => session.isReviewOnly.value);

const availableTabs = computed<ReviewConsoleTab[]>(() =>
  isAdmin.value ? ['tickets', 'sync', 'claims'] : ['tickets', 'sync'],
);

const viewTabRefs = ref<Record<ReviewConsoleTab, HTMLButtonElement | null>>({
  tickets: null,
  sync: null,
  claims: null,
});

function viewTabId(tab: ReviewConsoleTab): string {
  return `scs-review-view-tab-${uid}-${tab}`;
}

function handleViewTabKeydown(event: KeyboardEvent, current: ReviewConsoleTab): void {
  const tabs = availableTabs.value;
  const idx = tabs.indexOf(current);
  if (idx < 0) return;
  let nextIdx = -1;
  if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
  else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
  else if (event.key === 'Home') nextIdx = 0;
  else if (event.key === 'End') nextIdx = tabs.length - 1;

  if (nextIdx >= 0) {
    event.preventDefault();
    const nextTab = tabs[nextIdx]!;
    emit('update:activeTab', nextTab);
    const btn = viewTabRefs.value[nextTab];
    btn?.focus();
    btn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
}

const resolvedCounts = computed<Required<QueueCounts>>(() => {
  const isPendingScope =
    props.queueState === 'available' || props.queueState === 'mine' || props.queueState === 'all';
  const fallbackLen = isPendingScope ? props.items.length : 0;
  return {
    available:
      props.counts.available ??
      (props.queueState === 'available' ? props.items.length : fallbackLen),
    mine: props.counts.mine ?? (props.queueState === 'mine' ? props.items.length : 0),
    all: props.counts.all ?? fallbackLen,
    changesRequested:
      props.counts.changesRequested ??
      (props.queueState === 'changes_requested' ? props.items.length : 0),
    resolved: props.counts.resolved ?? (props.queueState === 'resolved' ? props.items.length : 0),
  };
});

const pendingTotalCount = computed(() => resolvedCounts.value.all);

const isPendingScope = computed(
  () =>
    props.queueState === 'available' || props.queueState === 'mine' || props.queueState === 'all',
);

const showAllPendingSubChip = computed(
  () =>
    isPendingScope.value &&
    (props.queueState === 'all' ||
      resolvedCounts.value.all > resolvedCounts.value.available + resolvedCounts.value.mine),
);

const emptyQueueStateText = computed(() => {
  if (props.typeFilter || props.searchQuery.trim() || props.resolvedStatus) {
    return '当前筛选条件下暂无匹配工单';
  }
  if (props.queueState === 'changes_requested') {
    return '暂无已退回等待修改的工单';
  }
  if (props.queueState === 'resolved') {
    return '暂无已审结的历史工单';
  }
  if (props.queueState !== 'all' && resolvedCounts.value.all > 0) {
    return '当前筛选条件下暂无匹配工单';
  }
  return '待审队列已清空';
});

const filteredItems = computed<QueueItem[]>(() => {
  const q = props.searchQuery.trim().toLowerCase();
  if (!q) return props.items;
  return props.items.filter((item) => {
    const code = formatTicketCode(item.id).toLowerCase();
    return (
      item.title.toLowerCase().includes(q) ||
      item.author.displayName.toLowerCase().includes(q) ||
      item.author.handle.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      code.includes(q)
    );
  });
});

// The default tab only counts as a filter while other tabs still hold tickets.
const hasActiveFilter = computed(() =>
  Boolean(
    props.typeFilter ||
    props.searchQuery.trim() ||
    props.resolvedStatus ||
    (isPendingScope.value && props.queueState !== 'all' && resolvedCounts.value.all > 0),
  ),
);

function queueItemDisplayTime(item: QueueItem): string {
  if (item.status === 'approved' || item.status === 'rejected' || item.status === 'withdrawn') {
    return item.decidedAt ?? item.updatedAt ?? item.submittedAt;
  }
  if (item.status === 'changes_requested') {
    return item.updatedAt ?? item.submittedAt;
  }
  return item.submittedAt;
}

function resetFilters(): void {
  if (props.queueState === 'resolved') {
    emit('update:resolvedStatus', '');
  } else if (isPendingScope.value) {
    emit('update:queueState', 'all');
  }
  emit('update:typeFilter', '');
  emit('update:searchQuery', '');
}

function handleTypeChange(event: Event): void {
  const val = (event.target as HTMLSelectElement).value as SubmissionType | '';
  emit('update:typeFilter', val);
}

function handleSearchInput(event: Event): void {
  const val = (event.target as HTMLInputElement).value;
  emit('update:searchQuery', val);
}

function queueItemHref(id: string): string {
  const params = new URLSearchParams();
  params.set('id', id);
  if (props.queueState !== 'available') {
    params.set('state', props.queueState);
  }
  if (props.queueState === 'resolved' && props.resolvedStatus) {
    params.set('status', props.resolvedStatus);
  }
  if (props.typeFilter) {
    params.set('type', props.typeFilter);
  }
  return withSiteBase(`/review/item?${params.toString()}`);
}

function handleQueueItemClick(event: MouseEvent, id: string): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  const onItemRoute =
    typeof window !== 'undefined' && /\/review\/item\/?$/.test(window.location.pathname);

  if (props.navigationMode === 'query' || onItemRoute) {
    event.preventDefault();
    if (props.activeTab !== 'tickets') {
      emit('update:activeTab', 'tickets');
    }
    emit('select', id);
    return;
  }

  // On /review/, let the internal <a> navigate smoothly via VitePress router to /review/item?id=<id>.
  emit('select', id);
}

function handleSessionRetry(): void {
  void session.refresh();
}
</script>

<template>
  <div ref="rootEl" class="scs-admin-console">
    <header class="scs-admin-toolbar">
      <div class="scs-admin-toolbar__left">
        <a :href="withSiteBase('/')" class="scs-admin-brand">
          <img
            :src="withSiteBase('/logo.svg')"
            alt=""
            width="24"
            height="24"
            class="scs-admin-brand__logo"
          />
          <span class="scs-admin-brand__word">SCSWiki 2.0</span>
        </a>

        <span class="scs-admin-toolbar__sep" aria-hidden="true" />

        <h1 class="scs-admin-toolbar__title">内容审核台</h1>
        <span class="scs-tag scs-admin-env-badge">
          {{ isReviewOnly || isAdmin ? '全局超管工作区' : '维护者工作区' }}
        </span>

        <div
          v-if="isAuthorized"
          class="scs-admin-view-switch"
          role="tablist"
          aria-label="审核台视图切换"
        >
          <button
            :id="viewTabId('tickets')"
            :ref="
              (el) => {
                viewTabRefs.tickets = el as HTMLButtonElement | null;
              }
            "
            type="button"
            role="tab"
            class="scs-admin-view-switch__btn"
            :class="{ 'is-active': activeTab === 'tickets' }"
            :aria-selected="activeTab === 'tickets' ? 'true' : 'false'"
            :tabindex="activeTab === 'tickets' ? 0 : -1"
            @click="emit('update:activeTab', 'tickets')"
            @keydown="handleViewTabKeydown($event, 'tickets')"
          >
            <span>待审工单</span>
            <span
              v-if="resolvedCounts.all > 0 || activeTab === 'tickets'"
              class="scs-admin-view-switch__count scs-tabular"
            >
              {{ resolvedCounts.all }}
            </span>
          </button>
          <button
            :id="viewTabId('sync')"
            :ref="
              (el) => {
                viewTabRefs.sync = el as HTMLButtonElement | null;
              }
            "
            type="button"
            role="tab"
            class="scs-admin-view-switch__btn"
            :class="{ 'is-active': activeTab === 'sync' }"
            :aria-selected="activeTab === 'sync' ? 'true' : 'false'"
            :tabindex="activeTab === 'sync' ? 0 : -1"
            @click="emit('update:activeTab', 'sync')"
            @keydown="handleViewTabKeydown($event, 'sync')"
          >
            <span>Git 同步队列</span>
          </button>
          <button
            v-if="isAdmin"
            :id="viewTabId('claims')"
            :ref="
              (el) => {
                viewTabRefs.claims = el as HTMLButtonElement | null;
              }
            "
            type="button"
            role="tab"
            class="scs-admin-view-switch__btn"
            :class="{ 'is-active': activeTab === 'claims' }"
            :aria-selected="activeTab === 'claims' ? 'true' : 'false'"
            :tabindex="activeTab === 'claims' ? 0 : -1"
            @click="emit('update:activeTab', 'claims')"
            @keydown="handleViewTabKeydown($event, 'claims')"
          >
            <span>认领审核</span>
            <span
              v-if="claimsPendingCount > 0"
              class="scs-admin-view-switch__count is-brand scs-tabular"
            >
              {{ claimsPendingCount }}
            </span>
          </button>
        </div>
      </div>

      <div class="scs-admin-toolbar__right">
        <span v-if="isAuthorized" class="scs-admin-toolbar__stat scs-tabular">
          <template v-if="activeTab === 'claims'">
            待审 {{ claimsPendingCount }} 条
            <template v-if="claimsReviewedCount > 0">
              · 本次已审 {{ claimsReviewedCount }} 条
            </template>
          </template>
          <template v-else>
            待审 {{ pendingTotalCount }} 条
            <template v-if="reviewedCount > 0"> · 本次已审 {{ reviewedCount }} 条</template>
          </template>
        </span>

        <a :href="withSiteBase('/')" class="scs-admin-toolbar__link">返回知识库</a>

        <div v-if="session.user.value" class="scs-admin-user">
          <span class="scs-avatar scs-admin-user__avatar" aria-hidden="true">
            <img
              v-if="session.user.value.avatarUrl"
              :src="session.user.value.avatarUrl"
              alt=""
              width="28"
              height="28"
            />
            <span v-else>{{
              isReviewOnly ? '管' : avatarInitial(session.user.value.displayName)
            }}</span>
          </span>
          <div v-if="isReviewOnly" class="scs-admin-user__stack">
            <span class="scs-admin-user__label">{{ session.user.value.displayName }}</span>
            <span class="scs-admin-user__sub">专职审核 · 不参与贡献</span>
          </div>
          <span v-else class="scs-admin-user__label">
            {{ session.user.value.displayName }}（{{
              session.user.value.role === 'admin'
                ? '管理员'
                : session.user.value.role === 'reviewer'
                  ? '维护者'
                  : '学生'
            }}）
          </span>
        </div>
      </div>
    </header>

    <div v-if="!isAuthorized" class="scs-admin-guard">
      <StateBlock v-if="!apiAvailable" state="disabled" />
      <StateBlock
        v-else-if="session.status.value === 'unknown' || session.status.value === 'loading'"
        state="loading"
        title="正在载入维护者审核工作台…"
      />
      <StateBlock
        v-else-if="session.status.value === 'unavailable'"
        state="error"
        @retry="handleSessionRetry"
      />
      <StateBlock
        v-else-if="session.status.value !== 'authenticated' || !session.user.value"
        state="login"
        title="需要登录维护者账号"
        text="请使用具备审核权限的维护者或管理员账号登录内容审核台。"
        :return-to="returnTo"
      />
      <StateBlock
        v-else
        state="forbidden"
        title="无法访问该页面"
        text="当前账号没有审核权限。"
        action-label="返回首页"
        action-href="/"
      />
    </div>

    <component :is="hasParentMain ? 'div' : 'main'" v-else class="scs-admin-main">
      <div
        v-if="activeTab === 'claims' && isAdmin"
        class="scs-admin-claims-tabpanel"
        role="tabpanel"
        :aria-labelledby="viewTabId('claims')"
      >
        <slot name="claims" />
      </div>

      <div
        v-else
        class="scs-admin-split"
        role="tabpanel"
        :aria-labelledby="viewTabId(activeTab === 'sync' ? 'sync' : 'tickets')"
      >
        <aside class="scs-admin-queue" aria-label="审核工单队列栏">
          <div class="scs-admin-queue__top">
            <div class="scs-segmented scs-admin-scope-bar" role="group" aria-label="队列状态筛选">
              <button
                type="button"
                class="scs-segmented__item scs-admin-scope-btn"
                :class="{ 'is-active': queueState === 'available' }"
                :aria-pressed="queueState === 'available'"
                @click="emit('update:queueState', 'available')"
              >
                <span>待审核</span>
                <span class="scs-admin-scope-btn__count scs-tabular">
                  {{ resolvedCounts.available }}
                </span>
              </button>
              <button
                type="button"
                class="scs-segmented__item scs-admin-scope-btn"
                :class="{ 'is-active': queueState === 'mine' }"
                :aria-pressed="queueState === 'mine'"
                @click="emit('update:queueState', 'mine')"
              >
                <span>我认领</span>
                <span class="scs-admin-scope-btn__count scs-tabular">
                  {{ resolvedCounts.mine }}
                </span>
              </button>
              <button
                type="button"
                class="scs-segmented__item scs-admin-scope-btn"
                :class="{ 'is-active': queueState === 'changes_requested' }"
                :aria-pressed="queueState === 'changes_requested'"
                @click="emit('update:queueState', 'changes_requested')"
              >
                <span>待修改</span>
                <span class="scs-admin-scope-btn__count scs-tabular">
                  {{ resolvedCounts.changesRequested }}
                </span>
              </button>
              <button
                type="button"
                class="scs-segmented__item scs-admin-scope-btn"
                :class="{ 'is-active': queueState === 'resolved' }"
                :aria-pressed="queueState === 'resolved'"
                @click="emit('update:queueState', 'resolved')"
              >
                <span>已处理</span>
                <span class="scs-admin-scope-btn__count scs-tabular">
                  {{ resolvedCounts.resolved }}
                </span>
              </button>
            </div>

            <div
              v-if="queueState === 'resolved'"
              class="scs-admin-subfilter"
              role="group"
              aria-label="已处理工单结果细分"
            >
              <button
                v-for="opt in [
                  { value: '' as const, label: '全部已审' },
                  { value: 'approved' as const, label: '已通过' },
                  { value: 'rejected' as const, label: '未通过' },
                  { value: 'withdrawn' as const, label: '已撤回' },
                ]"
                :key="opt.value || 'all-resolved'"
                type="button"
                class="scs-admin-subfilter__btn"
                :class="{ 'is-active': resolvedStatus === opt.value }"
                :aria-pressed="resolvedStatus === opt.value"
                @click="emit('update:resolvedStatus', opt.value)"
              >
                {{ opt.label }}
              </button>
            </div>

            <div
              v-else-if="showAllPendingSubChip"
              class="scs-admin-subfilter"
              role="group"
              aria-label="全部待审范围"
            >
              <button
                type="button"
                class="scs-admin-subfilter__btn scs-tabular"
                :class="{ 'is-active': queueState === 'all' }"
                :aria-pressed="queueState === 'all'"
                @click="emit('update:queueState', queueState === 'all' ? 'available' : 'all')"
              >
                全部待审（含他人审阅中 {{ resolvedCounts.all }}）
              </button>
            </div>

            <NativeSearch class="scs-admin-queue__search" aria-label="筛选与搜索工单">
              <div class="scs-admin-queue__search-grid">
                <label :for="typeSelectId" class="scs-visually-hidden">按投稿类型筛选</label>
                <select
                  :id="typeSelectId"
                  name="type"
                  class="scs-select scs-admin-control-32"
                  :value="typeFilter"
                  @change="handleTypeChange"
                >
                  <option value="">全部类型</option>
                  <option v-for="t in submissionTypes" :key="t" :value="t">
                    {{ SUBMISSION_TYPE_LABELS[t] }}
                  </option>
                </select>

                <label :for="searchInputId" class="scs-visually-hidden">搜索工单或提交人</label>
                <input
                  :id="searchInputId"
                  name="q"
                  type="search"
                  class="scs-input scs-admin-control-32"
                  :value="searchQuery"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck="false"
                  placeholder="搜索工单或提交人"
                  @input="handleSearchInput"
                />
              </div>
            </NativeSearch>
          </div>

          <div
            v-if="queueLoading && items.length === 0"
            class="scs-admin-queue__state"
            role="status"
            aria-busy="true"
          >
            <p class="scs-admin-queue__state-text">正在载入待审队列…</p>
            <div class="scs-skeleton-lines" aria-hidden="true">
              <div class="scs-skeleton-bar" />
              <div class="scs-skeleton-bar scs-skeleton-bar--short" />
              <div class="scs-skeleton-bar" />
            </div>
          </div>

          <div v-else-if="queueError" class="scs-admin-queue__state" role="alert">
            <p class="scs-admin-queue__state-error">{{ queueError }}</p>
            <button type="button" class="scs-btn scs-btn--secondary" @click="emit('retryQueue')">
              重新加载队列
            </button>
          </div>

          <div v-else-if="filteredItems.length === 0" class="scs-admin-queue__state" role="status">
            <p class="scs-admin-queue__state-text">
              {{ emptyQueueStateText }}
            </p>
            <button
              v-if="hasMore"
              type="button"
              class="scs-btn scs-btn--secondary scs-admin-queue__more-btn"
              :disabled="loadingMore"
              @click="emit('loadMore')"
            >
              {{ loadingMore ? '正在加载更多工单…' : '加载更多工单' }}
            </button>
            <button
              v-if="hasActiveFilter"
              type="button"
              class="scs-btn scs-btn--secondary"
              @click="resetFilters"
            >
              {{ queueState === 'resolved' ? '重置筛选条件' : '查看全部待办' }}
            </button>
          </div>

          <template v-else>
            <ul class="scs-admin-queue__list" role="list">
              <li v-for="item in filteredItems" :key="item.id" class="scs-admin-queue__li">
                <a
                  :href="queueItemHref(item.id)"
                  class="scs-admin-queue-item"
                  :class="{
                    'is-active': activeTab === 'tickets' && item.id === activeId,
                    'vp-raw': navigationMode === 'query',
                  }"
                  :aria-current="
                    activeTab === 'tickets' && item.id === activeId ? 'true' : undefined
                  "
                  @click="handleQueueItemClick($event, item.id)"
                >
                  <div class="scs-admin-queue-item__top">
                    <span class="scs-tag" :class="submissionTypeTagClass(item.type)">
                      {{ SUBMISSION_TYPE_LABELS[item.type] }}
                    </span>
                    <span
                      v-if="channelBadge(item.submittedVia)"
                      class="scs-tag scs-tag--indigo scs-mono"
                      :title="channelBadge(item.submittedVia)!.hint"
                    >
                      {{ channelBadge(item.submittedVia)!.label }}
                    </span>
                    <span
                      v-if="item.currentRevisionNo && item.currentRevisionNo > 1"
                      class="scs-tag scs-tabular"
                    >
                      第 {{ item.currentRevisionNo }} 版
                    </span>
                    <time
                      class="scs-admin-queue-item__time scs-tabular"
                      :datetime="queueItemDisplayTime(item)"
                    >
                      {{ formatRelativeTime(queueItemDisplayTime(item)) }}
                    </time>
                  </div>

                  <div class="scs-admin-queue-item__title">{{ item.title }}</div>

                  <div class="scs-admin-queue-item__bottom">
                    <span class="scs-avatar scs-admin-queue-item__avatar" aria-hidden="true">
                      {{ avatarInitial(item.author.displayName) }}
                    </span>
                    <span class="scs-admin-queue-item__author">{{ item.author.displayName }}</span>
                    <span
                      v-if="item.attachmentCount > 0"
                      class="scs-admin-queue-item__meta scs-tabular"
                    >
                      · 附件 {{ item.attachmentCount }}
                    </span>
                    <span
                      v-if="item.status === 'changes_requested'"
                      class="scs-tag scs-tag--warning scs-admin-queue-item__status"
                    >
                      待修改
                    </span>
                    <span
                      v-else-if="item.status === 'approved'"
                      class="scs-tag scs-tag--success scs-admin-queue-item__status scs-tabular"
                    >
                      已通过{{ item.awardedPoints != null ? ` +${item.awardedPoints}` : '' }}
                    </span>
                    <span
                      v-else-if="item.status === 'rejected'"
                      class="scs-tag scs-tag--danger scs-admin-queue-item__status"
                    >
                      未通过
                    </span>
                    <span
                      v-else-if="item.status === 'withdrawn'"
                      class="scs-tag scs-admin-queue-item__status"
                    >
                      已撤回
                    </span>
                    <span
                      v-else-if="item.claim"
                      class="scs-admin-queue-item__claim"
                      :class="{ 'is-mine': item.claim.isMine }"
                    >
                      {{ item.claim.isMine ? '我已认领' : `${item.claim.reviewer} 审核中` }}
                    </span>
                    <span v-else-if="!item.canClaim" class="scs-admin-queue-item__claim">
                      本人投稿
                    </span>
                  </div>
                </a>
              </li>
            </ul>

            <div v-if="hasMore" class="scs-admin-queue__more">
              <button
                type="button"
                class="scs-btn scs-btn--secondary scs-admin-queue__more-btn"
                :disabled="loadingMore"
                @click="emit('loadMore')"
              >
                {{ loadingMore ? '正在加载更多工单…' : '加载更多工单' }}
              </button>
            </div>
          </template>
        </aside>

        <div class="scs-admin-workspace">
          <slot />
        </div>
      </div>
    </component>
  </div>
</template>

<style>
/* ==========================================================================
   Full-Screen Review Console Layout & Strict 0-2px Shape Enforcement
   ========================================================================== */

/* Hide foreground reader chrome & floating pill buttons while review workbench is active */
.site-reader:has(.scs-admin-console) {
  --reader-inset: 0px;
  --reader-width: 100%;
  background: var(--scs-bg-page);
}

.site-reader:has(.scs-admin-console) > :is(.air-bar, header.air-bar) {
  display: none !important;
}

.site-reader:has(.scs-admin-console)
  :is(.reader-toolbar, .reader-nav, .reader-discover, .article-trail, .reader-footer) {
  display: none !important;
}

.site-reader:has(.scs-admin-console) :is(.reader-page, .reader-main, .reader-article) {
  width: 100% !important;
  max-width: none !important;
  margin: 0 !important;
  padding: 0 !important;
  min-height: 100svh;
}

.site-reader:has(.scs-admin-console) .vp-doc > div > h1 {
  display: none !important;
}

body:has(.scs-admin-console) :is(.scs-floating-actions, .scs-assistant) {
  display: none !important;
}

/* Re-anchor exact v01 semantic tokens inside .scs-admin-console so .site-reader never overrides them */
.scs-admin-console {
  --scs-bg-canvas: #f5f6fa;
  --scs-bg-page: #ffffff;
  --scs-bg-soft: #f5f5f7;
  --scs-bg-alt: #f8f8fa;
  --scs-text-primary: #19191d;
  --scs-text-secondary: #525259;
  --scs-text-subtle: #686870;
  --scs-line: #e3e3e8;
  --scs-line-strong: #ceced4;

  --scs-brand: #0066c6;
  --scs-brand-hover: #004f9e;
  --scs-brand-contrast: #ffffff;
  --scs-brand-soft: #eef4ff;
  --scs-brand-border: #c7d7fe;
  --scs-info-text: #1e40af;

  --scs-indigo-bg: #eef2ff;
  --scs-indigo-border: #c7d2fe;
  --scs-indigo-text: #3730a3;

  --scs-success: #15803d;
  --scs-success-hover: #166534;
  --scs-success-contrast: #ffffff;
  --scs-success-bg: #ecfdf5;
  --scs-success-border: #a7f3d0;
  --scs-success-text: #15803d;

  --scs-warning-bg: #fffbeb;
  --scs-warning-border: #f59e0b;
  --scs-warning-text: #92400e;

  --scs-danger: #b91c1c;
  --scs-danger-hover: #991b1b;
  --scs-danger-contrast: #ffffff;
  --scs-danger-bg: #fef2f2;
  --scs-danger-border: #fecaca;
  --scs-danger-text: #b91c1c;

  --admin-radius-shell: 0px;
  --admin-radius-control: 2px;
  --admin-radius-filter-item: 1px;

  display: flex;
  flex-direction: column;
  min-height: 100svh;
  width: 100%;
  border: 0;
  border-radius: 0px !important;
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-size: 14px;
  line-height: 1.55;
  box-sizing: border-box;
}

:root.dark .scs-admin-console,
.dark .scs-admin-console {
  --scs-bg-canvas: #12141c;
  --scs-bg-page: #1c1f2c;
  --scs-bg-soft: #242838;
  --scs-bg-alt: #171a24;
  --scs-text-primary: #eff1fb;
  --scs-text-secondary: #b8bed6;
  --scs-text-subtle: #9ba3c0;
  --scs-line: #353a50;
  --scs-line-strong: #4a516d;

  --scs-brand: #76b6ff;
  --scs-brand-hover: #a6d3ff;
  --scs-brand-contrast: #0b1220;
  --scs-brand-soft: rgba(118, 182, 255, 0.15);
  --scs-brand-border: rgba(118, 182, 255, 0.36);
  --scs-info-text: #bfdbfe;

  --scs-indigo-bg: rgba(129, 140, 248, 0.16);
  --scs-indigo-border: rgba(129, 140, 248, 0.36);
  --scs-indigo-text: #c7d2fe;

  --scs-success: #4ade80;
  --scs-success-hover: #86efac;
  --scs-success-contrast: #052e16;
  --scs-success-bg: rgba(34, 197, 94, 0.15);
  --scs-success-border: rgba(74, 222, 128, 0.38);
  --scs-success-text: #86efac;

  --scs-warning-bg: rgba(245, 158, 11, 0.15);
  --scs-warning-border: rgba(251, 191, 36, 0.45);
  --scs-warning-text: #fcd34d;

  --scs-danger: #f87171;
  --scs-danger-hover: #fca5a5;
  --scs-danger-contrast: #1f0707;
  --scs-danger-bg: rgba(239, 68, 68, 0.15);
  --scs-danger-border: rgba(248, 113, 113, 0.42);
  --scs-danger-text: #fca5a5;
}

/* Guarantee ZERO >2px border-radius anywhere in .scs-admin-console except .scs-avatar & .scs-status-dot */
.scs-admin-console :is(a, button, summary, input, select, textarea):focus-visible {
  outline: 2px solid var(--scs-brand) !important;
  outline-offset: 1px !important;
  border-radius: 2px !important;
}

.scs-admin-console
  :is(
    .scs-skeleton-bar,
    .scs-field-row__error-icon,
    .scs-btn__spinner,
    .scs-state-block__badge,
    dialog.scs-dialog,
    .scs-dialog__close,
    code,
    pre,
    details,
    summary
  ) {
  border-radius: 2px !important;
}

/* 5 Colored Square Type Tags (2px radius, WCAG AAA contrast in light & dark) */
.scs-admin-type--material {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-info-text);
}

.scs-admin-type--revision {
  background: var(--scs-indigo-bg);
  border-color: var(--scs-indigo-border);
  color: var(--scs-indigo-text);
}

.scs-admin-type--fix {
  background: #fff7ed;
  border-color: #fed7aa;
  color: #9a3412;
}

.scs-admin-type--event {
  background: #ecfeff;
  border-color: #a5f3fc;
  color: #155e75;
}

.scs-admin-type--faq {
  background: #faf5ff;
  border-color: #e9d5ff;
  color: #6b21a8;
}

:root.dark .scs-admin-console .scs-admin-type--fix,
.dark .scs-admin-console .scs-admin-type--fix {
  background: rgba(251, 146, 60, 0.16);
  border-color: rgba(251, 146, 60, 0.38);
  color: #fed7aa;
}

:root.dark .scs-admin-console .scs-admin-type--event,
.dark .scs-admin-console .scs-admin-type--event {
  background: rgba(34, 211, 238, 0.15);
  border-color: rgba(34, 211, 238, 0.36);
  color: #a5f3fc;
}

:root.dark .scs-admin-console .scs-admin-type--faq,
.dark .scs-admin-console .scs-admin-type--faq {
  background: rgba(192, 132, 252, 0.16);
  border-color: rgba(192, 132, 252, 0.38);
  color: #e9d5ff;
}

/* Top 52px Toolbar (0px shell radius) */
.scs-admin-console .scs-admin-toolbar {
  min-height: 52px;
  padding: 6px 16px;
  gap: 10px 16px;
  border-radius: 0px !important;
  background: var(--scs-bg-page);
  border-bottom: 1px solid var(--scs-line);
  flex: none;
}

.scs-admin-toolbar__left,
.scs-admin-toolbar__right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.scs-admin-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--scs-text-primary) !important;
  text-decoration: none !important;
  font-weight: 650;
  font-size: 16px;
  letter-spacing: -0.025em;
  border-radius: 2px;
}

.scs-admin-brand__logo {
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 0px !important;
}

:root.dark .scs-admin-console .scs-admin-brand__logo,
.dark .scs-admin-console .scs-admin-brand__logo {
  filter: brightness(0) invert(0.93);
}

.scs-admin-toolbar__sep {
  width: 1px;
  height: 18px;
  background: var(--scs-line-strong);
  flex: none;
}

.scs-admin-toolbar__title {
  margin: 0 !important;
  padding: 0 !important;
  font-size: 16px !important;
  font-weight: 650 !important;
  line-height: 1.28 !important;
  color: var(--scs-text-primary) !important;
  letter-spacing: -0.01em !important;
}

.scs-admin-env-badge {
  font-size: 11.5px;
  padding: 1px 6px;
}

.scs-admin-view-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-inline-start: 6px;
  padding: 2px;
  background: var(--scs-bg-soft);
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
}

.scs-admin-view-switch__btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 28px;
  padding: 3px 10px;
  border: 1px solid transparent;
  border-radius: 1px !important;
  background: transparent;
  color: var(--scs-text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.2;
  cursor: pointer;
}

.scs-admin-view-switch__btn:hover {
  color: var(--scs-text-primary);
}

.scs-admin-view-switch__btn.is-active {
  background: var(--scs-bg-page);
  border-color: var(--scs-line);
  color: var(--scs-brand);
  font-weight: 620;
}

.scs-admin-view-switch__count {
  padding: 0 5px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-size: 11px;
  line-height: 1.4;
}

.scs-admin-view-switch__btn.is-active .scs-admin-view-switch__count,
.scs-admin-view-switch__count.is-brand {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-info-text);
}

.scs-admin-toolbar__stat {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
}

.scs-admin-toolbar__link {
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: 2px !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13px;
  font-weight: 520;
  text-decoration: none !important;
}

.scs-admin-toolbar__link:hover {
  background: var(--scs-bg-soft);
  border-color: var(--scs-line);
  color: var(--scs-brand) !important;
}

.scs-admin-user {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding-inline-start: 4px;
}

.scs-admin-user__avatar {
  width: 28px;
  height: 28px;
  font-size: 12px;
}

.scs-admin-user__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  line-height: 1.22;
}

.scs-admin-user__label {
  color: var(--scs-text-primary);
  font-size: 13px;
  font-weight: 560;
  white-space: nowrap;
}

.scs-admin-user__sub {
  color: var(--scs-text-secondary);
  font-size: 11.5px;
  font-weight: 480;
  white-space: nowrap;
}

.scs-admin-main,
.scs-admin-claims-tabpanel {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* Guard Container */
.scs-admin-guard {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 16px;
  background: var(--scs-bg-alt);
}

.scs-admin-guard .scs-state-block {
  max-width: 520px;
  width: 100%;
  box-shadow: none;
}

/* Main Split Workbench (Left 330px Queue + Right Main Workspace) */
.scs-admin-console .scs-admin-split {
  flex: 1;
  display: grid;
  grid-template-columns: 330px minmax(0, 1fr);
  align-items: stretch;
  min-height: calc(100svh - 53px);
}

.scs-admin-console .scs-admin-queue {
  background: var(--scs-bg-alt);
  border-right: 1px solid var(--scs-line);
  border-radius: 0px !important;
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: calc(100svh - 53px);
  position: sticky;
  top: 0;
}

.scs-admin-queue__top {
  padding: 10px 12px;
  border-bottom: 1px solid var(--scs-line);
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: none;
}

.scs-admin-scope-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  width: 100%;
  padding: 2px;
  gap: 2px;
  border-radius: 2px !important;
}

.scs-admin-console .scs-admin-scope-bar .scs-segmented__item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  min-height: 30px;
  padding: 4px 3px;
  font-size: 11.5px;
  line-height: 1.2;
  white-space: nowrap;
  border-radius: 1px !important;
  box-shadow: none;
}

.scs-admin-console .scs-admin-scope-bar .scs-segmented__item.is-active::after {
  content: '';
  position: absolute;
  inset: auto 2px 0;
  border-block-end: 2px solid var(--scs-brand);
}

.scs-admin-scope-btn__count {
  font-size: 11px;
  opacity: 0.9;
}

.scs-admin-subfilter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.scs-admin-subfilter__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  padding: 2px 8px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-page);
  color: var(--scs-text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 530;
  line-height: 1.25;
  cursor: pointer;
}

.scs-admin-subfilter__btn:hover {
  color: var(--scs-text-primary);
  border-color: var(--scs-line-strong);
}

.scs-admin-subfilter__btn.is-active {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-info-text);
  font-weight: 620;
}

.scs-admin-queue-item__status {
  margin-inline-start: auto;
  font-size: 11px;
  padding: 0 5px;
}

.scs-admin-queue__search {
  display: block;
}

.scs-admin-queue__search-grid {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  gap: 6px;
}

.scs-admin-console .scs-admin-control-32 {
  min-height: 32px !important;
  height: 32px;
  padding: 4px 8px !important;
  font-size: 12.5px !important;
  line-height: 1.3;
}

.scs-admin-queue__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow-y: auto;
  flex: 1;
}

.scs-admin-queue__li {
  margin: 0 !important;
  padding: 0 !important;
}

.scs-admin-queue__li::marker {
  content: '';
}

.scs-admin-console .scs-admin-queue-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--scs-line);
  border-left: 3px solid transparent;
  border-radius: 0px !important;
}

.scs-admin-queue-item__top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.scs-admin-queue-item__time {
  margin-inline-start: auto;
  color: var(--scs-text-subtle);
  font-size: 11.5px;
  white-space: nowrap;
}

.scs-admin-queue-item__title {
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.42;
  overflow-wrap: anywhere;
}

.scs-admin-queue-item__bottom {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: var(--scs-text-secondary);
}

.scs-admin-queue-item__avatar {
  width: 20px;
  height: 20px;
  font-size: 10.5px;
}

.scs-admin-queue-item__author {
  font-weight: 500;
  color: var(--scs-text-secondary);
}

.scs-admin-queue-item__meta {
  color: var(--scs-text-subtle);
}

.scs-admin-queue-item__claim {
  margin-inline-start: auto;
  padding: 0 5px;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-soft);
  color: var(--scs-text-secondary);
  font-size: 11px;
  line-height: 1.45;
}

.scs-admin-queue-item__claim.is-mine {
  background: var(--scs-brand-soft);
  border-color: var(--scs-brand-border);
  color: var(--scs-info-text);
  font-weight: 550;
}

.scs-admin-queue__state {
  padding: 20px 14px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.scs-admin-queue__state-text {
  margin: 0 !important;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.scs-admin-queue__state-error {
  margin: 0 !important;
  color: var(--scs-danger-text);
  font-size: 13px;
  line-height: 1.5;
}

.scs-admin-queue__more {
  padding: 10px 12px;
  border-top: 1px solid var(--scs-line);
  background: var(--scs-bg-page);
}

.scs-admin-queue__more-btn {
  width: 100%;
  justify-content: center;
  border-radius: 2px !important;
}

.scs-admin-workspace {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--scs-bg-page);
  border-radius: 0px !important;
}

/* Responsive Breakpoints (<= 900px & <= 760px & 320px safe reflow) */
@media (max-width: 900px) {
  .scs-admin-console .scs-admin-split {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }

  .scs-admin-console .scs-admin-queue {
    position: static;
    max-height: 300px;
    border-right: 0;
    border-bottom: 1px solid var(--scs-line);
  }
}

@media (max-width: 760px) {
  .scs-admin-console .scs-admin-control-32 {
    min-height: 40px !important;
    height: auto;
    font-size: 16px !important;
  }

  .scs-admin-queue__search-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .scs-admin-user__label {
    white-space: normal;
  }
}
</style>
