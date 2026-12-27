<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import {
  buildClaimSemesterRows,
  CLAIM_CARD_EVIDENCE_LABELS,
  CLAIM_DETAIL_EVIDENCE_LABELS,
  CLAIM_STATUS_LABELS,
  claimEvidenceBadgeClass,
  claimStatusTagClass,
  decideAdminGitClaim,
  formatClaimCode,
  listAllAdminGitClaimsByStatus,
  resolveClaimEstimatedPoints,
  type AdminGitClaimItem,
  type ClaimFilterStatus,
} from '../../api/admin-claims';
import { ApiError } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import { formatDateTime, formatRelativeTime } from './ReviewShell.vue';
import StateBlock from './StateBlock.vue';

const props = withDefaults(
  defineProps<{
    initialPendingItems?: AdminGitClaimItem[];
    nowMs?: number;
  }>(),
  {
    initialPendingItems: () => [],
    nowMs: () => Date.now(),
  },
);

const emit = defineEmits<{
  pendingCountChange: [count: number];
  decided: [];
}>();

const STATUS_TABS: ReadonlyArray<{ key: ClaimFilterStatus; label: string }> = [
  { key: 'pending', label: '待审核' },
  { key: 'verified', label: '已通过' },
  { key: 'rejected', label: '已驳回' },
];

const EMPTY_TITLE_BY_STATUS: Record<ClaimFilterStatus, string> = {
  pending: '当前没有待审核的历史认领申请',
  verified: '暂无已核验通过的历史认领记录',
  rejected: '暂无已驳回的历史认领记录',
};

const session = useSession();
const uid = useId();
const detailHeadingId = `scs-claim-title-${uid}`;
const statementHeadingId = `scs-claim-stmt-${uid}`;
const tableHeadingId = `scs-claim-table-${uid}`;
const noteInputId = `scs-claim-note-${uid}`;

const activeStatus = ref<ClaimFilterStatus>('pending');
const statusTabRefs = ref<Array<HTMLButtonElement | null>>([]);

const claimsByStatus = ref<Record<ClaimFilterStatus, AdminGitClaimItem[]>>({
  pending: [...props.initialPendingItems],
  verified: [],
  rejected: [],
});
const hasFetchedOnce = ref(false);
const loading = ref(false);
const loadError = ref('');

const selectedId = ref<string>(props.initialPendingItems[0]?.id ?? '');
const decisionNote = ref('');
const decidingAction = ref<'verified' | 'rejected' | null>(null);
const actionNotice = ref('');
const actionError = ref('');

let loadSeq = 0;

const statusCounts = computed<Record<ClaimFilterStatus, number>>(() => ({
  pending: claimsByStatus.value.pending.length,
  verified: claimsByStatus.value.verified.length,
  rejected: claimsByStatus.value.rejected.length,
}));

const currentItems = computed<AdminGitClaimItem[]>(() => claimsByStatus.value[activeStatus.value]);

const activeClaim = computed<AdminGitClaimItem | null>(() => {
  if (!selectedId.value) return null;
  return currentItems.value.find((item) => item.id === selectedId.value) ?? null;
});

const isSelfClaim = computed<boolean>(() => {
  const claim = activeClaim.value;
  const me = session.user.value;
  if (!claim || !me) return false;
  return claim.user.id === me.id || claim.user.handle.toLowerCase() === me.handle.toLowerCase();
});

const estimatedPoints = computed<number>(() => {
  if (!activeClaim.value) return 0;
  return resolveClaimEstimatedPoints(activeClaim.value);
});

const verifyButtonLabel = computed<string>(() => {
  if (estimatedPoints.value > 0) {
    return `核验通过（补发 +${estimatedPoints.value} 贡献值）`;
  }
  return '核验通过（已达历史上限）';
});

const semesterRows = computed(() => {
  if (!activeClaim.value) return [];
  return buildClaimSemesterRows(activeClaim.value);
});

function statusTabId(status: ClaimFilterStatus): string {
  return `scs-claims-status-tab-${uid}-${status}`;
}

function syncSelectionAfterLoad(preferredNextId?: string): void {
  const list = currentItems.value;
  if (list.length === 0) {
    selectedId.value = '';
    return;
  }
  if (preferredNextId && list.some((item) => item.id === preferredNextId)) {
    selectedId.value = preferredNextId;
    return;
  }
  if (selectedId.value && list.some((item) => item.id === selectedId.value)) {
    return;
  }
  selectedId.value = list[0]!.id;
}

async function loadAllStatuses(preferredNextId?: string): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';

  const targetStatus = activeStatus.value;
  const secondaryStatuses = (['pending', 'verified', 'rejected'] as const).filter(
    (st) => st !== targetStatus,
  );

  try {
    const [primaryList, secA, secB] = await Promise.all([
      listAllAdminGitClaimsByStatus(targetStatus),
      listAllAdminGitClaimsByStatus(secondaryStatuses[0]!).catch(() => null),
      listAllAdminGitClaimsByStatus(secondaryStatuses[1]!).catch(() => null),
    ]);

    if (seq !== loadSeq) return;

    const nextMap: Record<ClaimFilterStatus, AdminGitClaimItem[]> = {
      ...claimsByStatus.value,
      [targetStatus]: primaryList,
    };
    if (secA !== null) {
      nextMap[secondaryStatuses[0]!] = secA;
    }
    if (secB !== null) {
      nextMap[secondaryStatuses[1]!] = secB;
    }

    claimsByStatus.value = nextMap;
    hasFetchedOnce.value = true;
    emit('pendingCountChange', nextMap.pending.length);
    syncSelectionAfterLoad(preferredNextId);
  } catch (err) {
    if (seq !== loadSeq) return;
    loadError.value =
      err instanceof ApiError ? err.message : '暂时无法载入历史贡献认领列表，请稍后重试。';
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
    }
  }
}

function selectStatus(next: ClaimFilterStatus, focusTab = false): void {
  if (activeStatus.value !== next) {
    activeStatus.value = next;
    decisionNote.value = '';
    actionError.value = '';
    syncSelectionAfterLoad();
    void loadAllStatuses();
  }
  if (focusTab) {
    const idx = STATUS_TABS.findIndex((t) => t.key === next);
    const btn = idx >= 0 ? statusTabRefs.value[idx] : null;
    btn?.focus();
    btn?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
}

function handleStatusKeydown(event: KeyboardEvent, index: number): void {
  const total = STATUS_TABS.length;
  let nextIdx = -1;
  if (event.key === 'ArrowRight') nextIdx = (index + 1) % total;
  else if (event.key === 'ArrowLeft') nextIdx = (index - 1 + total) % total;
  else if (event.key === 'Home') nextIdx = 0;
  else if (event.key === 'End') nextIdx = total - 1;

  if (nextIdx >= 0) {
    event.preventDefault();
    selectStatus(STATUS_TABS[nextIdx]!.key, true);
  }
}

function selectClaim(id: string): void {
  if (selectedId.value === id) return;
  selectedId.value = id;
  decisionNote.value = '';
  actionError.value = '';
}

async function handleDecision(decision: 'verified' | 'rejected'): Promise<void> {
  const current = activeClaim.value;
  if (
    !current ||
    current.status !== 'pending' ||
    decidingAction.value !== null ||
    isSelfClaim.value
  ) {
    return;
  }

  decidingAction.value = decision;
  actionError.value = '';
  actionNotice.value = '';

  const previousOrder = currentItems.value.map((item) => item.id);
  const oldIdx = previousOrder.indexOf(current.id);
  const remainingCandidateId = previousOrder.filter((id) => id !== current.id)[
    Math.max(0, Math.min(oldIdx, previousOrder.length - 2))
  ];

  const trimmedNote = decisionNote.value.trim();

  try {
    const res = await decideAdminGitClaim(current.id, {
      decision,
      ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
      ...(decision === 'verified' ? { expectedPoints: estimatedPoints.value } : {}),
    });

    decisionNote.value = '';
    emit('decided');

    if (decision === 'verified') {
      actionNotice.value =
        res.awardedPoints > 0
          ? `已核验通过「${current.authorName}」的历史提交身份认领（补发 +${res.awardedPoints} 贡献值）。`
          : `已核验通过「${current.authorName}」的历史提交身份认领（账号已达历史累计 200 分上限）。`;
    } else {
      actionNotice.value = `已驳回「${current.authorName}」的历史提交身份认领申请。`;
    }

    await loadAllStatuses(remainingCandidateId);
  } catch (err) {
    if (err instanceof ApiError && err.code === 'version_conflict') {
      actionError.value = '预计补发的荣誉贡献值已变化，已自动刷新最新折算分值，请核对后重新确认。';
      await loadAllStatuses(current.id);
    } else {
      actionError.value =
        err instanceof ApiError ? err.message : '提交认领审核结果失败，请稍后重试。';
    }
  } finally {
    decidingAction.value = null;
  }
}

watch(
  () => props.initialPendingItems,
  (items) => {
    if (!hasFetchedOnce.value && items.length > 0 && claimsByStatus.value.pending.length === 0) {
      claimsByStatus.value = {
        ...claimsByStatus.value,
        pending: [...items],
      };
      syncSelectionAfterLoad();
    }
  },
);

onMounted(() => {
  void loadAllStatuses();
});
</script>

<template>
  <div class="scs-claims-view">
    <!-- Left Column: Status Filter Tabs & Claim Queue -->
    <aside class="scs-claims-sidebar" aria-label="历史贡献身份认领申请队列">
      <div class="scs-claims-tabs" role="tablist" aria-label="认领状态筛选">
        <button
          v-for="(tab, idx) in STATUS_TABS"
          :id="statusTabId(tab.key)"
          :key="tab.key"
          :ref="
            (el) => {
              statusTabRefs[idx] = el as HTMLButtonElement | null;
            }
          "
          type="button"
          role="tab"
          class="scs-claims-tab scs-tabular"
          :aria-selected="activeStatus === tab.key ? 'true' : 'false'"
          :tabindex="activeStatus === tab.key ? 0 : -1"
          @click="selectStatus(tab.key)"
          @keydown="handleStatusKeydown($event, idx)"
        >
          {{ tab.label }} ({{ statusCounts[tab.key] }})
        </button>
      </div>

      <div
        class="scs-claims-list-panel"
        role="tabpanel"
        :aria-labelledby="statusTabId(activeStatus)"
      >
        <div
          v-if="loading && currentItems.length === 0"
          class="scs-claims-sidebar__state"
          role="status"
          aria-busy="true"
        >
          <p class="scs-claims-sidebar__state-text">正在载入认领申请列表…</p>
          <div class="scs-skeleton-lines" aria-hidden="true">
            <div class="scs-skeleton-bar" />
            <div class="scs-skeleton-bar scs-skeleton-bar--short" />
            <div class="scs-skeleton-bar" />
          </div>
        </div>

        <div
          v-else-if="loadError && currentItems.length === 0"
          class="scs-claims-sidebar__state"
          role="alert"
        >
          <p class="scs-claims-sidebar__state-err">{{ loadError }}</p>
          <button
            type="button"
            class="scs-btn scs-btn--secondary scs-claims-retry-btn"
            @click="loadAllStatuses()"
          >
            重新加载
          </button>
        </div>

        <div v-else-if="currentItems.length === 0" class="scs-claims-sidebar__state" role="status">
          <p class="scs-claims-sidebar__state-text">{{ EMPTY_TITLE_BY_STATUS[activeStatus] }}</p>
        </div>

        <ul v-else class="scs-claims-list" role="list">
          <li v-for="item in currentItems" :key="item.id" class="scs-claims-list__li">
            <button
              type="button"
              class="scs-claim-card"
              :class="{ 'is-active': item.id === selectedId }"
              :aria-current="item.id === selectedId ? 'true' : undefined"
              @click="selectClaim(item.id)"
            >
              <span class="scs-claim-card__top">
                <span
                  class="scs-tag scs-claim-card__badge"
                  :class="claimEvidenceBadgeClass(item.evidence)"
                >
                  {{ CLAIM_CARD_EVIDENCE_LABELS[item.evidence] }}
                </span>
                <time class="scs-claim-card__time scs-tabular" :datetime="item.createdAt">
                  {{ formatRelativeTime(item.createdAt, nowMs) }}
                </time>
              </span>

              <strong class="scs-claim-card__author">{{ item.authorName }}</strong>
              <span class="scs-claim-card__email scs-mono">{{ item.emailMasked }}</span>
              <span class="scs-claim-card__meta scs-tabular">
                申请人：{{ item.user.displayName }} (@{{ item.user.handle }}) ·
                {{ item.commitCount }} 次提交
              </span>
            </button>
          </li>
        </ul>
      </div>
    </aside>

    <!-- Right Detail Pane -->
    <div class="scs-claims-main">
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

      <div v-if="loading && !activeClaim" class="scs-claims-empty-pad">
        <StateBlock state="loading" title="正在载入历史提交认领详情…" />
      </div>

      <div v-else-if="loadError && !activeClaim" class="scs-claims-empty-pad">
        <StateBlock
          state="error"
          title="无法加载认领审核详情"
          :text="loadError"
          @retry="loadAllStatuses()"
        />
      </div>

      <div v-else-if="!activeClaim" class="scs-claims-empty-pad">
        <StateBlock
          state="empty"
          :title="EMPTY_TITLE_BY_STATUS[activeStatus]"
          text="可在左侧切换「待审核」「已通过」「已驳回」查看历史 Git 提交身份认领记录。"
        />
      </div>

      <article v-else class="scs-claims-detail" :aria-labelledby="detailHeadingId">
        <div class="scs-claims-detail__body">
          <!-- Top Metadata Header -->
          <div class="scs-claims-head">
            <div class="scs-claims-head__badges">
              <span class="scs-mono scs-claims-head__code">{{
                formatClaimCode(activeClaim.id)
              }}</span>

              <span class="scs-tag scs-claims-tag" :class="claimStatusTagClass(activeClaim.status)">
                <span class="scs-status-dot" aria-hidden="true" />
                <span>{{ CLAIM_STATUS_LABELS[activeClaim.status] }}</span>
              </span>

              <span class="scs-tag scs-claims-tag scs-claims-tag--evidence">
                {{ CLAIM_DETAIL_EVIDENCE_LABELS[activeClaim.evidence] }}
              </span>
            </div>

            <h2 :id="detailHeadingId" class="scs-claims-head__title">
              认领历史 Git 提交身份：{{ activeClaim.authorName }}
            </h2>

            <div class="scs-claims-head__meta">
              <span
                >申请人：{{ activeClaim.user.displayName }} (@{{ activeClaim.user.handle }})</span
              >
              <span class="scs-claims-head__dot" aria-hidden="true">·</span>
              <span>
                历史提交邮箱：<span class="scs-mono">{{ activeClaim.emailMasked }}</span>
              </span>
              <span class="scs-claims-head__dot" aria-hidden="true">·</span>
              <span class="scs-tabular">
                提交时间：<time :datetime="activeClaim.createdAt">{{
                  formatDateTime(activeClaim.createdAt)
                }}</time>
              </span>
            </div>
          </div>

          <!-- Section 1: Claimant Statement -->
          <section class="scs-claims-section">
            <h3 :id="statementHeadingId" class="scs-claims-section__title">申请人认领说明</h3>
            <div class="scs-claims-statement">
              {{ activeClaim.statement?.trim() || '系统自动凭据匹配，无需人工说明。' }}
            </div>
          </section>

          <!-- Section 2: Semester Commits & Honour Points Breakdown Table -->
          <section class="scs-claims-section">
            <h3 :id="tableHeadingId" class="scs-claims-section__title">
              历史提交明细与荣誉贡献值折算
            </h3>

            <div
              class="scs-claims-table-wrap"
              role="region"
              :aria-labelledby="tableHeadingId"
              tabindex="0"
            >
              <table class="scs-claims-table">
                <caption class="scs-visually-hidden">
                  按历史学期统计的有效提交次数与荣誉贡献值折算明细
                </caption>
                <thead>
                  <tr>
                    <th scope="col">历史学期</th>
                    <th scope="col">有效提交次数</th>
                    <th scope="col">
                      {{
                        activeClaim.status === 'verified'
                          ? '实际折算荣誉贡献值'
                          : '预计折算荣誉贡献值'
                      }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in semesterRows" :key="row.semester">
                    <th scope="row" class="scs-mono">{{ row.semester }}</th>
                    <td class="scs-tabular">{{ row.commits }} 次提交</td>
                    <td class="scs-tabular" :class="{ 'is-positive': row.isPositive }">
                      {{ row.pointsText }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p class="scs-claims-footnote">
              核验通过后将自动写入历史学期账本并点亮「历史共建者」勋章，不计入当前超管账号，也不挤占本学期排行。
            </p>
          </section>
        </div>

        <!-- Bottom Sticky Action Bar -->
        <div
          v-if="activeClaim.status === 'pending'"
          class="scs-claims-action-bar"
          :class="{ 'is-self-blocked': isSelfClaim }"
        >
          <template v-if="isSelfClaim">
            <p class="scs-claims-self-notice" role="status">
              不能审核本人提交的认领申请，请使用专职全局超管账号审核
            </p>
            <div class="scs-claims-action-bar__btns">
              <button
                type="button"
                class="scs-btn scs-btn--danger scs-claims-btn scs-claims-btn--reject"
                disabled
              >
                驳回认领
              </button>
              <button
                type="button"
                class="scs-btn scs-btn--success scs-claims-btn scs-claims-btn--verify"
                disabled
              >
                {{ verifyButtonLabel }}
              </button>
            </div>
          </template>

          <template v-else>
            <label :for="noteInputId" class="scs-claims-action-bar__label">审核操作</label>

            <input
              :id="noteInputId"
              v-model="decisionNote"
              name="decisionNote"
              type="text"
              maxlength="500"
              class="scs-input scs-claims-action-bar__input"
              :disabled="decidingAction !== null"
              placeholder="输入审核备注或驳回原因（如：核对仓库提交记录一致）"
            />

            <div class="scs-claims-action-bar__btns">
              <AsyncButton
                type="button"
                kind="danger"
                class="scs-claims-btn scs-claims-btn--reject"
                :pending="decidingAction === 'rejected'"
                :disabled="decidingAction !== null"
                @click="handleDecision('rejected')"
              >
                驳回认领
              </AsyncButton>

              <AsyncButton
                type="button"
                kind="success"
                class="scs-claims-btn scs-claims-btn--verify"
                :pending="decidingAction === 'verified'"
                :disabled="decidingAction !== null"
                @click="handleDecision('verified')"
              >
                {{ verifyButtonLabel }}
              </AsyncButton>
            </div>
          </template>
        </div>

        <div v-else class="scs-claims-action-bar scs-claims-action-bar--decided" role="status">
          <span
            v-if="activeClaim.status === 'verified'"
            class="scs-tag scs-tag--success scs-claims-tag scs-tabular"
          >
            <span class="scs-status-dot" aria-hidden="true" />
            <span>已核验通过 · 补发 +{{ activeClaim.awardedPoints ?? 0 }} 贡献值</span>
          </span>
          <span v-else class="scs-tag scs-tag--danger scs-claims-tag">
            <span class="scs-status-dot" aria-hidden="true" />
            <span>{{ activeClaim.status === 'revoked' ? '已撤销认领' : '已驳回认领' }}</span>
          </span>

          <span v-if="activeClaim.decidedAt" class="scs-claims-decided__meta scs-tabular">
            审核时间：{{ formatDateTime(activeClaim.decidedAt) }}
          </span>

          <span v-if="activeClaim.decisionNote" class="scs-claims-decided__note">
            审核备注：{{ activeClaim.decisionNote }}
          </span>
        </div>
      </article>
    </div>
  </div>
</template>

<style>
.scs-claims-view {
  flex: 1;
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  align-items: stretch;
  min-height: calc(100svh - 53px);
  width: 100%;
  min-width: 0;
}

.scs-claims-sidebar {
  background: var(--scs-bg-alt);
  border-right: 1px solid var(--scs-line);
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: calc(100svh - 53px);
  position: sticky;
  top: 0;
}

.scs-claims-tabs {
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  scrollbar-width: none;
  background: var(--scs-bg-page);
  border-bottom: 1px solid var(--scs-line);
  flex: none;
}

.scs-claims-tabs::-webkit-scrollbar {
  display: none;
}

.scs-admin-console .scs-claims-tab {
  position: relative;
  flex: 1 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 10px 12px;
  border: 0;
  border-radius: 0 !important;
  background: transparent;
  color: var(--scs-text-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 560;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
}

.scs-admin-console .scs-claims-tab:hover {
  color: var(--scs-text-primary);
  background: var(--scs-bg-alt);
}

.scs-admin-console .scs-claims-tab[aria-selected='true'] {
  color: var(--scs-brand);
  font-weight: 620;
}

.scs-admin-console .scs-claims-tab[aria-selected='true']::after {
  content: '';
  position: absolute;
  inset: auto 12px 0;
  border-block-end: 2px solid var(--scs-brand);
}

.scs-claims-list-panel {
  flex: 1;
  overflow-y: auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.scs-claims-sidebar__state {
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.scs-claims-sidebar__state-text {
  margin: 0 !important;
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.55;
}

.scs-claims-sidebar__state-err {
  margin: 0 !important;
  color: var(--scs-danger-text);
  font-size: 13px;
  line-height: 1.55;
}

.scs-claims-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
}

.scs-claims-list__li {
  margin: 0 !important;
  padding: 0 !important;
}

.scs-claims-list__li::marker {
  content: '';
}

.scs-admin-console .scs-claim-card {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  padding: 14px 16px;
  border: 0;
  border-bottom: 1px solid var(--scs-line);
  border-radius: 0 !important;
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}

.scs-admin-console .scs-claim-card:hover {
  background: var(--scs-bg-soft);
}

.scs-admin-console .scs-claim-card.is-active,
.scs-admin-console .scs-claim-card[aria-current='true'] {
  background: var(--scs-brand-soft);
}

.scs-claim-card__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.scs-admin-console .scs-claims-view .scs-claim-card__badge,
.scs-admin-console .scs-claims-view .scs-claims-tag,
.scs-admin-console .scs-claims-view .scs-claims-retry-btn,
.scs-admin-console .scs-claims-view .scs-claims-action-bar__input,
.scs-admin-console .scs-claims-view .scs-claims-btn {
  border-radius: 4px !important;
}

.scs-claim-card__time {
  color: var(--scs-text-secondary);
  font-size: 12px;
  white-space: nowrap;
}

.scs-claim-card__author {
  color: var(--scs-text-primary);
  font-size: 14.5px;
  font-weight: 650;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.scs-claim-card__email {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.scs-claim-card__meta {
  color: var(--scs-text-secondary);
  font-size: 12.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* Right Detail Column */
.scs-claims-main {
  background: var(--scs-bg-page);
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.scs-claims-empty-pad {
  padding: 28px 32px;
}

.scs-claims-detail {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.scs-claims-detail__body {
  flex: 1;
  padding: 26px 36px 32px;
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}

.scs-claims-head {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--scs-line);
}

.scs-claims-head__badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-claims-head__code {
  color: var(--scs-text-secondary);
  font-size: 13px;
  font-weight: 500;
}

.scs-claims-tag--evidence {
  background: var(--scs-bg-soft);
  border-color: var(--scs-line);
  color: var(--scs-text-primary);
}

.scs-claims-head__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 21px !important;
  font-weight: 680 !important;
  line-height: 1.32 !important;
  letter-spacing: -0.015em;
  overflow-wrap: anywhere;
}

.scs-claims-head__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  color: var(--scs-text-secondary);
  font-size: 13.5px;
  line-height: 1.5;
}

.scs-claims-head__dot {
  color: var(--scs-text-subtle);
}

.scs-claims-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.scs-claims-section__title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  color: var(--scs-text-primary) !important;
  font-size: 14.5px !important;
  font-weight: 650 !important;
  line-height: 1.4 !important;
}

.scs-admin-console .scs-claims-view .scs-claims-statement {
  padding: 14px 16px;
  border: 1px solid var(--scs-line);
  border-radius: 6px !important;
  background: var(--scs-bg-alt);
  color: var(--scs-text-primary);
  font-size: 14px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.scs-admin-console .scs-claims-view .scs-claims-table-wrap {
  width: 100%;
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--scs-line);
  border-radius: 6px !important;
  background: var(--scs-bg-page);
}

.scs-claims-table {
  display: table !important;
  width: 100% !important;
  border-collapse: collapse !important;
  margin: 0 !important;
  font-size: 13.5px;
}

.scs-claims-table tr {
  background: transparent !important;
  border: 0 !important;
}

.scs-claims-table th,
.scs-claims-table td {
  padding: 12px 18px;
  border: 0 !important;
  border-bottom: 1px solid var(--scs-line) !important;
  text-align: left;
  vertical-align: middle;
}

.scs-claims-table thead th {
  background: var(--scs-bg-alt) !important;
  color: var(--scs-text-secondary);
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.scs-claims-table tbody th,
.scs-claims-table tbody td {
  background: var(--scs-bg-page) !important;
}

.scs-claims-table tbody th {
  font-weight: 500;
  color: var(--scs-text-primary);
  white-space: nowrap;
}

.scs-claims-table tbody tr:last-child th,
.scs-claims-table tbody tr:last-child td {
  border-bottom: 0 !important;
}

.scs-claims-table td.is-positive {
  color: var(--scs-success-text);
  font-weight: 640;
}

.scs-claims-footnote {
  margin: 2px 0 0 !important;
  color: var(--scs-text-secondary) !important;
  font-size: 12.5px !important;
  line-height: 1.6 !important;
}

/* Sticky Bottom Action Bar */
.scs-claims-action-bar {
  margin-top: auto;
  position: sticky;
  bottom: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  min-height: 68px;
  padding: 14px 36px;
  background: var(--scs-bg-page);
  border-top: 1px solid var(--scs-line);
}

.scs-claims-action-bar__label {
  flex: none;
  color: var(--scs-text-primary);
  font-size: 13.5px;
  font-weight: 640;
  white-space: nowrap;
}

.scs-admin-console .scs-claims-view .scs-claims-action-bar__input {
  flex: 1 1 260px;
  min-width: 0;
  min-height: 38px !important;
  height: 38px;
  padding: 6px 12px !important;
  font-size: 13.5px !important;
}

.scs-claims-action-bar__btns {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-inline-start: auto;
}

.scs-admin-console .scs-claims-view .scs-claims-btn {
  min-height: 38px !important;
  padding: 7px 16px !important;
  font-size: 13.5px !important;
  font-weight: 600;
}

.scs-admin-console .scs-claims-view .scs-claims-btn--reject {
  border-color: var(--scs-danger);
}

.scs-claims-self-notice {
  margin: 0 !important;
  padding: 7px 12px;
  border: 1px solid var(--scs-warning-border);
  border-radius: 4px;
  background: var(--scs-warning-bg);
  color: var(--scs-warning-text) !important;
  font-size: 13px !important;
  font-weight: 560;
  line-height: 1.45 !important;
}

.scs-claims-action-bar--decided {
  gap: 10px 16px;
}

.scs-claims-decided__meta,
.scs-claims-decided__note {
  color: var(--scs-text-secondary);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* Responsive Single-Column Stack on Narrow Viewports (320px - 959px) */
@media (max-width: 959px) {
  .scs-claims-view {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }

  .scs-claims-sidebar {
    position: static;
    max-height: 320px;
    border-right: 0;
    border-bottom: 1px solid var(--scs-line);
  }

  .scs-claims-detail__body {
    padding: 20px 16px 24px;
  }

  .scs-claims-action-bar {
    position: static;
    padding: 14px 16px;
  }

  .scs-claims-empty-pad {
    padding: 20px 16px;
  }
}

@media (max-width: 640px) {
  .scs-admin-console .scs-claims-view .scs-claims-action-bar__input {
    flex: 1 1 100%;
    height: auto;
    min-height: 40px !important;
    font-size: 16px !important;
  }

  .scs-claims-action-bar__btns {
    width: 100%;
    margin-inline-start: 0;
  }

  .scs-admin-console .scs-claims-view .scs-claims-btn {
    flex: 1 1 auto;
  }

  .scs-claims-table th,
  .scs-claims-table td {
    padding: 10px 12px;
  }
}
</style>
