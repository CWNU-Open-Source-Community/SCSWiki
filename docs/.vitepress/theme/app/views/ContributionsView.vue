<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { z } from 'zod';
import { submissionStatuses, submissionTypes } from '@scswiki/shared/enums';
import {
  contributionsResponseSchema,
  notificationsResponseSchema,
  readNotificationsResponseSchema,
  type LedgerEntry,
} from '@scswiki/shared/contracts/profile';
import {
  submissionsResponseSchema,
  type SubmissionListItem,
} from '@scswiki/shared/contracts/submission-endpoints';
import { ROUTES } from '@scswiki/shared/routes';
import { apiAvailable, withSiteBase } from '../../api/base';
import { ApiError, useApi } from '../../api/client';
import { useQueryParams } from '../composables/useQueryParams';
import { useSession } from '../composables/useSession';
import AsyncButton from '../ui/AsyncButton.vue';
import StateBlock from '../ui/StateBlock.vue';

type SubmissionStatus = (typeof submissionStatuses)[number];
type SubmissionType = (typeof submissionTypes)[number];
type NotificationItem = z.infer<typeof notificationsResponseSchema>['items'][number];
type SemesterPointItem = z.infer<typeof contributionsResponseSchema>['bySemester'][number];

const session = useSession();
const query = useQueryParams(['status'] as const);

const navItems = [
  { key: 'account', label: '我的账号', href: '/account/' },
  { key: 'identities', label: '账号绑定', href: '/account/identities' },
  { key: 'qq', label: '绑定 QQ', href: '/account/qq' },
  { key: 'contributions', label: '我的贡献', href: '/account/contributions' },
] as const;

const statusFilters: ReadonlyArray<{ value: '' | SubmissionStatus; label: string }> = [
  { value: '', label: '全部' },
  { value: 'draft', label: '草稿' },
  { value: 'submitted', label: '待审核' },
  { value: 'in_review', label: '审核中' },
  { value: 'changes_requested', label: '待修改' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '未通过' },
  { value: 'withdrawn', label: '已撤回' },
];

const summaryLoading = ref(false);
const summaryError = ref('');
const totalPoints = ref(0);
const bySemester = ref<SemesterPointItem[]>([]);
const ledgerItems = ref<LedgerEntry[]>([]);
const ledgerExpanded = ref(true);

const notifications = ref<NotificationItem[]>([]);
const unreadCount = ref(0);
const markingAllRead = ref(false);
const markingReadId = ref<string | null>(null);

const submissionsLoading = ref(false);
const submissionsError = ref('');
const submissions = ref<SubmissionListItem[]>([]);

let submissionsReqSeq = 0;

const activeStatusFilter = computed<'' | SubmissionStatus>(() => {
  const raw = query.values.value.status.trim();
  if ((submissionStatuses as readonly string[]).includes(raw)) {
    return raw as SubmissionStatus;
  }
  return '';
});

const currentReturnTo = computed(() => {
  if (!activeStatusFilter.value) return '/account/contributions';
  return `/account/contributions?status=${encodeURIComponent(activeStatusFilter.value)}`;
});

function selectStatusFilter(nextValue: '' | SubmissionStatus): void {
  query.set({ status: nextValue || undefined }, { push: true });
}

function formatSemester(sem: string): string {
  const match = /^(20\d{2})-(Spring|Fall)$/.exec(sem);
  if (!match) return sem;
  return `${match[1]} ${match[2] === 'Fall' ? '秋季学期' : '春季学期'}`;
}

function formatSubmissionType(type: SubmissionType): string {
  switch (type) {
    case 'course_material':
      return '补充课程资料';
    case 'event_entry':
      return '竞赛与活动';
    case 'page_revision':
      return '修订现有词条';
    case 'faq_guide':
      return '新建导学 / FAQ';
    case 'quick_fix':
      return '快速纠错';
  }
}

function editDraftHref(type: SubmissionType, id: string): string {
  const slugByType: Record<SubmissionType, string> = {
    course_material: 'material',
    event_entry: 'event',
    page_revision: 'revise',
    faq_guide: 'faq',
    quick_fix: 'fix',
  };
  return withSiteBase(`/contribute/${slugByType[type]}?draft=${encodeURIComponent(id)}`);
}

function detailHref(id: string): string {
  return withSiteBase(`/account/contribution?id=${encodeURIComponent(id)}`);
}

function editHrefForNotification(item: NotificationItem): string | null {
  if (item.kind !== 'submission.changes_requested' || item.payload.resolution === 'superseded') {
    return null;
  }
  const subId = typeof item.payload.submissionId === 'string' ? item.payload.submissionId : null;
  if (!subId) return null;

  const matchedSub = submissions.value.find((sub) => sub.id === subId);
  if (matchedSub) {
    if (matchedSub.status !== 'changes_requested') return null;
    return editDraftHref(matchedSub.type, subId);
  }

  const rawType = typeof item.payload.type === 'string' ? item.payload.type : '';
  if ((submissionTypes as readonly string[]).includes(rawType)) {
    return editDraftHref(rawType as SubmissionType, subId);
  }
  return null;
}

/**
 * Composes user-facing submission status copy per F3.7 & F5.8.
 */
function describeSubmissionStatus(item: SubmissionListItem): {
  label: string;
  tagClass: string;
} {
  switch (item.status) {
    case 'draft':
      return { label: '草稿', tagClass: '' };
    case 'submitted':
      return { label: '待审核', tagClass: 'scs-tag--brand' };
    case 'in_review':
      return { label: '审核中', tagClass: 'scs-tag--indigo' };
    case 'changes_requested':
      return { label: '待修改', tagClass: 'scs-tag--warning' };
    case 'rejected':
      return { label: '未通过', tagClass: 'scs-tag--danger' };
    case 'withdrawn':
      return { label: '已撤回', tagClass: '' };
    case 'approved': {
      if (
        item.gitSyncStatus === 'pr_open' ||
        item.gitSyncStatus === 'syncing' ||
        item.gitSyncStatus === 'pending'
      ) {
        return { label: '已通过，正在发布到网站', tagClass: 'scs-tag--success' };
      }
      if (item.gitSyncStatus === 'synced') {
        return { label: '已发布，网站更新可能需要几分钟', tagClass: 'scs-tag--success' };
      }
      if (item.gitSyncStatus === 'failed_retryable' || item.gitSyncStatus === 'failed_terminal') {
        return { label: '已通过，检索已生效（Git 同步待重试）', tagClass: 'scs-tag--success' };
      }
      return { label: '已通过', tagClass: 'scs-tag--success' };
    }
  }
}

function formatLedgerKind(entry: LedgerEntry): string {
  if (entry.kind === 'legacy_award') return '历史 Git 提交荣誉';
  if (entry.kind === 'reversal') return '积分冲正';
  if (entry.kind === 'adjustment') return '维护组积分调整';
  switch (entry.pointReason) {
    case 'course_material':
      return '课程资料奖励';
    case 'event_entry':
      return '竞赛活动奖励';
    case 'page_revision':
      return '词条修订奖励';
    case 'faq_guide':
      return '导学与 FAQ 奖励';
    case 'major_guide':
      return '体系深度导学奖励';
    case 'quick_fix':
      return '快速纠错奖励';
    default:
      return '投稿过审奖励';
  }
}

function formatNotification(item: NotificationItem): {
  title: string;
  body: string;
  submissionId: string | null;
} {
  const p = item.payload;
  const subId = typeof p.submissionId === 'string' ? p.submissionId : null;
  const subTitle = typeof p.title === 'string' && p.title ? `《${p.title}》` : '你的投稿';

  switch (item.kind) {
    case 'submission.approved': {
      const pts = typeof p.points === 'number' ? `，获得 +${p.points} 贡献值` : '';
      return {
        title: `投稿已通过审核${pts}`,
        body: `${subTitle} 已纳入知识库检索并进入 Git 归档同步。`,
        submissionId: subId,
      };
    }
    case 'submission.changes_requested': {
      const note = typeof p.noteToAuthor === 'string' && p.noteToAuthor ? p.noteToAuthor : '';
      if (p.resolution === 'superseded') {
        return {
          title: `退回工单已由新单替代并关闭：${subTitle}`,
          body:
            note || '维护者已将该退回工单标记由新提交工单替代并归档关闭（无需再次在原单重交）。',
          submissionId: subId,
        };
      }
      return {
        title: `投稿待补充修改：${subTitle}`,
        body: note || '维护者提出了补充修订建议，请查看详情后继续编辑提交。',
        submissionId: subId,
      };
    }
    case 'submission.rejected': {
      const note = typeof p.noteToAuthor === 'string' && p.noteToAuthor ? p.noteToAuthor : '';
      return {
        title: `投稿未通过审核：${subTitle}`,
        body: note || '请查看投稿详情了解具体原因。',
        submissionId: subId,
      };
    }
    case 'points.adjusted': {
      const pts =
        typeof p.points === 'number' ? (p.points >= 0 ? `+${p.points}` : `${p.points}`) : '';
      const note = typeof p.note === 'string' ? p.note : '贡献值流水已更新。';
      return {
        title: `贡献值变动通知 ${pts}`.trim(),
        body: note,
        submissionId: subId,
      };
    }
    case 'git_claim.decided': {
      const author = typeof p.authorName === 'string' ? p.authorName : '历史署名';
      const decision = p.decision === 'verified' ? '已核验通过' : '未通过核验';
      const pts =
        typeof p.awardedPoints === 'number' && p.awardedPoints > 0
          ? `，发放 +${p.awardedPoints} 荣誉贡献值`
          : '';
      return {
        title: `历史 Git 提交认领${decision}`,
        body: `署名「${author}」的认领申请${decision}${pts}。`,
        submissionId: null,
      };
    }
  }
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

async function loadSummaryAndNotifications(): Promise<void> {
  summaryLoading.value = true;
  summaryError.value = '';
  try {
    const [contribRes, notifRes] = await Promise.all([
      useApi().request(ROUTES.meContributions, {
        method: 'GET',
        schema: contributionsResponseSchema,
      }),
      useApi().request(ROUTES.meNotifications, {
        method: 'GET',
        schema: notificationsResponseSchema,
      }),
    ]);

    totalPoints.value = contribRes.totalPoints;
    bySemester.value = contribRes.bySemester;
    ledgerItems.value = contribRes.items;

    notifications.value = notifRes.items;
    unreadCount.value = notifRes.unreadCount;
  } catch (err) {
    summaryError.value = err instanceof ApiError ? err.message : '载入贡献汇总与通知失败。';
  } finally {
    summaryLoading.value = false;
  }
}

async function loadSubmissionsList(): Promise<void> {
  const seq = ++submissionsReqSeq;
  submissionsLoading.value = true;
  submissionsError.value = '';

  try {
    const statusQuery = activeStatusFilter.value || undefined;
    const res = await useApi().request(ROUTES.submissions, {
      method: 'GET',
      query: { status: statusQuery },
      schema: submissionsResponseSchema,
    });
    if (seq !== submissionsReqSeq) return;
    submissions.value = res.items;
  } catch (err) {
    if (seq !== submissionsReqSeq) return;
    submissionsError.value = err instanceof ApiError ? err.message : '载入投稿列表失败。';
  } finally {
    if (seq === submissionsReqSeq) {
      submissionsLoading.value = false;
    }
  }
}

async function initContributionsView(): Promise<void> {
  if (!apiAvailable || typeof window === 'undefined') return;
  await session.ensure();
  if (session.status.value === 'authenticated') {
    await Promise.all([loadSummaryAndNotifications(), loadSubmissionsList()]);
  }
}

async function handleMarkAllRead(): Promise<void> {
  if (markingAllRead.value || unreadCount.value === 0) return;
  markingAllRead.value = true;
  try {
    await useApi().request(ROUTES.meNotificationsRead, {
      method: 'POST',
      body: { all: true },
      schema: readNotificationsResponseSchema,
    });
    const stamp = new Date().toISOString();
    notifications.value = notifications.value.map((n) => ({
      ...n,
      readAt: n.readAt ?? stamp,
    }));
    unreadCount.value = 0;
  } catch {
    // Silent non-critical failure; user can retry.
  } finally {
    markingAllRead.value = false;
  }
}

async function handleMarkOneRead(id: string): Promise<void> {
  if (markingReadId.value) return;
  markingReadId.value = id;
  try {
    await useApi().request(ROUTES.meNotificationsRead, {
      method: 'POST',
      body: { ids: [id] },
      schema: readNotificationsResponseSchema,
    });
    const stamp = new Date().toISOString();
    notifications.value = notifications.value.map((n) =>
      n.id === id ? { ...n, readAt: n.readAt ?? stamp } : n,
    );
    unreadCount.value = notifications.value.filter((n) => n.readAt === null).length;
  } finally {
    markingReadId.value = null;
  }
}

watch(
  () => activeStatusFilter.value,
  () => {
    if (session.status.value === 'authenticated') {
      void loadSubmissionsList();
    }
  },
);

watch(
  () => session.status.value,
  (nextStatus) => {
    if (
      nextStatus === 'authenticated' &&
      submissions.value.length === 0 &&
      !submissionsLoading.value
    ) {
      void Promise.all([loadSummaryAndNotifications(), loadSubmissionsList()]);
    }
  },
);

onMounted(() => {
  void initContributionsView();
});
</script>

<template>
  <div class="scs-app-page scs-account-center">
    <StateBlock v-if="!apiAvailable" state="disabled" />

    <StateBlock
      v-else-if="session.status.value === 'unknown' || session.status.value === 'loading'"
      state="loading"
    />

    <StateBlock
      v-else-if="session.status.value === 'unavailable'"
      state="error"
      title="暂时无法载入我的贡献"
      text="无法连接投稿与积分服务，请检查网络后重试。"
      @retry="initContributionsView"
    />

    <StateBlock
      v-else-if="session.status.value !== 'authenticated' || !session.user.value"
      state="login"
      :return-to="currentReturnTo"
      text="登录后即可查看你的投稿审核进度、贡献值流水与站内通知。"
    />

    <template v-else>
      <!-- Shared Account Center Secondary Navigation -->
      <nav class="scs-account-subnav" aria-label="个人中心导航">
        <div class="scs-segmented">
          <a
            v-for="item in navItems"
            :key="item.key"
            :href="withSiteBase(item.href)"
            class="scs-segmented__item"
            :class="{ 'is-active': item.key === 'contributions' }"
            :aria-current="item.key === 'contributions' ? 'page' : undefined"
          >
            {{ item.label }}
          </a>
        </div>
      </nav>

      <!-- Top Grid: Points & Semester Summary + Notifications Inbox -->
      <div class="scs-contrib-top-grid">
        <!-- A. Points & Semester Summary -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-contrib-points-heading">
          <div class="scs-account-section__head scs-account-section__head--split">
            <div>
              <h2 id="scs-contrib-points-heading" class="scs-account-section__title">
                贡献值与学期汇总
              </h2>
              <p class="scs-account-section__sub">
                每一次资料整理、词条修订与勘误过审都会计入个人贡献值档案。
              </p>
            </div>

            <a :href="withSiteBase('/leaderboard/')" class="scs-btn scs-btn--secondary">
              贡献值排行榜
            </a>
          </div>

          <p v-if="summaryError" role="alert" class="scs-field-row__error">
            <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
            <span>{{ summaryError }}</span>
          </p>

          <div class="scs-contrib-points-banner">
            <div class="scs-contrib-points-banner__total">
              <span class="scs-contrib-points-banner__label">累计总贡献值</span>
              <strong class="scs-contrib-points-banner__num scs-tabular">
                {{
                  summaryLoading && totalPoints === 0 ? session.user.value.totalPoints : totalPoints
                }}
              </strong>
            </div>

            <div v-if="bySemester.length > 0" class="scs-contrib-semesters">
              <span
                v-for="sem in bySemester"
                :key="sem.semester"
                class="scs-tag scs-tag--brand scs-tabular"
              >
                {{ formatSemester(sem.semester) }} ·
                {{ sem.points >= 0 ? `+${sem.points}` : sem.points }}
              </span>
            </div>
          </div>

          <!-- Collapsible Recent Points Ledger -->
          <div class="scs-contrib-ledger">
            <div class="scs-contrib-ledger__head">
              <h3 class="scs-id-subhead">最近贡献值流水</h3>
              <button
                v-if="ledgerItems.length > 0"
                type="button"
                class="scs-auth-switch-btn"
                :aria-expanded="ledgerExpanded ? 'true' : 'false'"
                @click="ledgerExpanded = !ledgerExpanded"
              >
                {{ ledgerExpanded ? '收起流水' : `展开流水 (${ledgerItems.length})` }}
              </button>
            </div>

            <p v-if="!summaryLoading && ledgerItems.length === 0" class="scs-field-row__help">
              暂无积分流水记录。第一条投稿过审后将在此展示贡献值明细。
            </p>

            <ul v-else-if="ledgerExpanded" class="scs-ledger-list" role="list">
              <li v-for="entry in ledgerItems" :key="entry.id" class="scs-ledger-item">
                <div class="scs-ledger-item__left">
                  <div class="scs-ledger-item__tags">
                    <span class="scs-tag">{{ formatLedgerKind(entry) }}</span>
                    <span class="scs-tag scs-tabular">{{ formatSemester(entry.semester) }}</span>
                    <span v-if="entry.mergedIntoLedgerId" class="scs-tag scs-tag--warning">
                      已合并计分
                    </span>
                  </div>

                  <a
                    v-if="entry.submissionId"
                    :href="detailHref(entry.submissionId)"
                    class="scs-ledger-item__title"
                  >
                    {{ entry.title || entry.note || '查看关联投稿' }}
                  </a>
                  <span v-else class="scs-ledger-item__title">
                    {{ entry.title || entry.note || formatLedgerKind(entry) }}
                  </span>

                  <span class="scs-text-muted scs-tabular">
                    {{ formatDateTime(entry.createdAt) }}
                  </span>
                </div>

                <strong
                  class="scs-ledger-item__pts scs-tabular"
                  :class="{
                    'is-positive': entry.points > 0,
                    'is-negative': entry.points < 0,
                  }"
                >
                  {{ entry.points > 0 ? `+${entry.points}` : entry.points }}
                </strong>
              </li>
            </ul>
          </div>
        </section>

        <!-- B. In-Site Notifications Inbox -->
        <section class="scs-card scs-account-section" aria-labelledby="scs-contrib-notif-heading">
          <div class="scs-account-section__head scs-account-section__head--split">
            <div class="scs-account-section__title-bar">
              <h2 id="scs-contrib-notif-heading" class="scs-account-section__title">站内通知</h2>
              <span v-if="unreadCount > 0" class="scs-tag scs-tag--brand scs-tabular">
                {{ unreadCount }} 条未读
              </span>
            </div>

            <AsyncButton
              v-if="unreadCount > 0"
              type="button"
              kind="secondary"
              :pending="markingAllRead"
              @click="handleMarkAllRead"
            >
              全部标为已读
            </AsyncButton>
          </div>

          <p v-if="!summaryLoading && notifications.length === 0" class="scs-field-row__help">
            暂无站内通知。投稿审核结果与历史认领进展将在此推送。
          </p>

          <ul v-else class="scs-notif-list" role="list">
            <li
              v-for="notif in notifications"
              :key="notif.id"
              class="scs-notif-item"
              :class="{ 'is-unread': notif.readAt === null }"
            >
              <div class="scs-notif-item__head">
                <div class="scs-notif-item__title-wrap">
                  <span
                    v-if="notif.readAt === null"
                    class="scs-status-dot scs-notif-dot"
                    aria-hidden="true"
                  />
                  <strong>{{ formatNotification(notif).title }}</strong>
                </div>
                <span class="scs-text-muted scs-tabular">
                  {{ formatDateTime(notif.createdAt) }}
                </span>
              </div>

              <p class="scs-notif-item__body">{{ formatNotification(notif).body }}</p>

              <div class="scs-notif-item__actions">
                <div class="scs-notif-item__links">
                  <a
                    v-if="editHrefForNotification(notif)"
                    :href="editHrefForNotification(notif)!"
                    class="scs-notif-edit-cta"
                  >
                    按意见修改重交 →
                  </a>
                  <a
                    v-if="formatNotification(notif).submissionId"
                    :href="detailHref(formatNotification(notif).submissionId!)"
                    class="scs-notif-link"
                  >
                    查看投稿详情 →
                  </a>
                </div>
                <button
                  v-if="notif.readAt === null"
                  type="button"
                  class="scs-auth-switch-btn"
                  :disabled="markingReadId === notif.id"
                  @click="handleMarkOneRead(notif.id)"
                >
                  标为已读
                </button>
              </div>
            </li>
          </ul>
        </section>
      </div>

      <!-- 2. My Submissions List -->
      <section class="scs-card scs-account-section" aria-labelledby="scs-my-subs-heading">
        <div class="scs-account-section__head scs-account-section__head--split">
          <div>
            <h2 id="scs-my-subs-heading" class="scs-account-section__title">我的投稿列表</h2>
            <p class="scs-account-section__sub">
              跟踪草稿、待审核与已发布投稿的状态及 Git 同步进度。
            </p>
          </div>

          <a :href="withSiteBase('/contribute/')" class="scs-btn scs-btn--primary">新建投稿</a>
        </div>

        <!-- Status Filter Bar synced with ?status= -->
        <div class="scs-segmented" role="group" aria-label="按投稿状态筛选">
          <button
            v-for="tab in statusFilters"
            :key="tab.value || 'all'"
            type="button"
            class="scs-segmented__item"
            :class="{ 'is-active': activeStatusFilter === tab.value }"
            :aria-pressed="activeStatusFilter === tab.value ? 'true' : 'false'"
            @click="selectStatusFilter(tab.value)"
          >
            {{ tab.label }}
          </button>
        </div>

        <StateBlock
          v-if="submissionsError"
          state="error"
          :text="submissionsError"
          @retry="loadSubmissionsList"
        />

        <div v-else-if="submissionsLoading && submissions.length === 0" class="scs-skeleton-lines">
          <div class="scs-skeleton-bar" />
          <div class="scs-skeleton-bar scs-skeleton-bar--short" />
        </div>

        <!-- Strict F3.7 Empty State Copy & Action -->
        <StateBlock
          v-else-if="submissions.length === 0"
          state="empty"
          title="暂无投稿记录"
          text="还没有投稿。可以从一处纠错开始。"
          action-label="去投稿"
          action-href="/contribute/"
        />

        <ul v-else class="scs-sub-list" role="list">
          <li v-for="sub in submissions" :key="sub.id" class="scs-sub-row">
            <div class="scs-sub-row__main">
              <div class="scs-sub-row__badges">
                <span class="scs-tag scs-tag--indigo">{{ formatSubmissionType(sub.type) }}</span>
                <span class="scs-tag" :class="describeSubmissionStatus(sub).tagClass">
                  {{ describeSubmissionStatus(sub).label }}
                </span>
                <span
                  v-if="sub.awardedPoints !== null && sub.awardedPoints > 0"
                  class="scs-tag scs-tag--brand scs-tabular"
                >
                  +{{ sub.awardedPoints }} 贡献值
                </span>
              </div>

              <a :href="detailHref(sub.id)" class="scs-sub-row__title">
                {{ sub.title }}
              </a>

              <div class="scs-sub-row__meta scs-tabular">
                <span v-if="sub.pagePath || sub.targetKey" class="scs-mono">
                  目标：{{ sub.pagePath || sub.targetKey }}
                </span>
                <span>
                  {{
                    sub.submittedAt
                      ? `提交于 ${formatDateTime(sub.submittedAt)}`
                      : `保存于 ${formatDateTime(sub.updatedAt)}`
                  }}
                </span>
              </div>
            </div>

            <div class="scs-sub-row__actions">
              <a
                v-if="sub.status === 'draft' || sub.status === 'changes_requested'"
                :href="editDraftHref(sub.type, sub.id)"
                class="scs-btn scs-btn--primary"
              >
                {{ sub.status === 'changes_requested' ? '按意见修改' : '继续编辑' }}
              </a>
              <a :href="detailHref(sub.id)" class="scs-btn scs-btn--secondary">查看详情</a>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style>
.scs-contrib-top-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr);
  gap: 20px;
  align-items: start;
}

.scs-contrib-points-banner {
  padding: 16px 18px;
  border: 1px solid var(--scs-brand-border);
  border-radius: 8px;
  background: var(--scs-brand-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
}

.scs-contrib-points-banner__total {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.scs-contrib-points-banner__label {
  color: var(--scs-info-text);
  font-size: 12.5px;
  font-weight: 600;
}

.scs-contrib-points-banner__num {
  color: var(--scs-brand);
  font-size: 28px;
  font-weight: 700;
  line-height: 1.15;
}

.scs-contrib-semesters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-contrib-ledger {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-contrib-ledger__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scs-ledger-list,
.scs-notif-list,
.scs-sub-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-ledger-item {
  margin: 0 !important;
  padding: 11px 14px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.scs-ledger-item__left {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.scs-ledger-item__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-ledger-item__title {
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 560;
  line-height: 1.45;
  text-decoration: none;
  overflow-wrap: anywhere;
}

a.scs-ledger-item__title:hover {
  color: var(--scs-brand);
  text-decoration: underline;
}

.scs-ledger-item__pts {
  flex: none;
  font-size: 16px;
  font-weight: 700;
  color: var(--scs-text-secondary);
}

.scs-ledger-item__pts.is-positive {
  color: var(--scs-success-text);
}

.scs-ledger-item__pts.is-negative {
  color: var(--scs-danger-text);
}

.scs-notif-item {
  margin: 0 !important;
  padding: 12px 14px;
  border: 1px solid var(--scs-line);
  border-radius: 8px;
  background: var(--scs-bg-alt);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.scs-notif-item.is-unread {
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
}

.scs-notif-item__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
}

.scs-notif-item__title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  color: var(--scs-text-primary);
}

.scs-notif-dot {
  color: var(--scs-brand);
}

.scs-notif-item__body {
  margin: 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 13px !important;
  line-height: 1.6 !important;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.scs-notif-item__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-notif-item__links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.scs-notif-link {
  color: var(--scs-brand);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
}

.scs-notif-edit-cta {
  padding: 3px 9px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text) !important;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
}

.scs-notif-link:hover,
.scs-notif-edit-cta:hover {
  text-decoration: underline;
}

.scs-sub-row {
  margin: 0 !important;
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 10px;
  background: var(--scs-bg-alt);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 18px;
  transition: border-color 140ms ease;
}

.scs-sub-row:hover {
  border-color: var(--scs-brand-border);
}

.scs-sub-row__main {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.scs-sub-row__badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-sub-row__title {
  color: var(--scs-text-primary) !important;
  font-size: 15.5px;
  font-weight: 620;
  line-height: 1.4;
  text-decoration: none !important;
  overflow-wrap: anywhere;
}

.scs-sub-row__title:hover {
  color: var(--scs-brand) !important;
}

.scs-sub-row__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  color: var(--scs-text-subtle);
  font-size: 12.5px;
  line-height: 1.45;
}

.scs-sub-row__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 920px) {
  .scs-contrib-top-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
