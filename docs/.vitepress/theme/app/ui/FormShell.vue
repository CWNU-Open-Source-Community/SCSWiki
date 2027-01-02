<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue';
import {
  submissionsResponseSchema,
  type SubmissionDetail,
  type SubmissionListItem,
} from '@scswiki/shared/contracts/submission-endpoints';
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import { pointTiers } from '@scswiki/shared/points';
import { ROUTES } from '@scswiki/shared/routes';
import type { DraftSaveState } from '../composables/useSubmissionDraft';
import { apiAvailable, withSiteBase } from '../../api/base';
import { useApi } from '../../api/client';
import { useSession } from '../composables/useSession';
import AsyncButton from './AsyncButton.vue';
import FormErrors from './FormErrors.vue';

export type FormShellRemoteDetail = {
  readonly id: string;
  readonly status: SubmissionDetail['status'];
  readonly title: string;
  readonly currentRevisionNo: number;
  readonly latestReview?: {
    readonly action: string;
    readonly noteToAuthor: string | null;
    readonly createdAt: string;
  } | null;
};

const props = withDefaults(
  defineProps<{
    type: SubmissionType;
    title: string;
    subtitle?: string;
    saveState: DraftSaveState;
    busy: boolean;
    errors: Record<string, string>;
    restored: boolean;
    authExpired?: boolean;
    conflict?: boolean;
    cooldown?: number;
    fieldLabels?: Record<string, string>;
    submitLabel?: string;
    saveLabel?: string;
    remoteDetail?: FormShellRemoteDetail | null;
  }>(),
  {
    subtitle: '无需使用 Git，提交后由学院维护者审核入库',
    authExpired: false,
    conflict: false,
    cooldown: 0,
    submitLabel: '提交后台审核',
    saveLabel: '保存草稿',
    remoteDetail: null,
  },
);

const emit = defineEmits<{
  save: [];
  submit: [];
  discard: [];
  reloadRemote: [];
  keepLocal: [];
}>();

const session = useSession();
const isReviewOnly = computed(() => session.isReviewOnly.value);
const uid = useId();
const headingId = `scs-form-heading-${uid}`;
const revisionHeadingId = `scs-form-revision-${uid}`;
const errorsSummaryRef = ref<{ focus: () => void } | null>(null);

const formRouteByType: Record<SubmissionType, string> = {
  course_material: '/contribute/material',
  event_entry: '/contribute/event',
  page_revision: '/contribute/revise',
  faq_guide: '/contribute/faq',
  quick_fix: '/contribute/fix',
};

function formatShortTicketCode(id: string): string {
  const suffix =
    id
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(-6) || '000000';
  return `#SUB-${suffix}`;
}

function editHrefForItem(item: Pick<SubmissionListItem, 'id' | 'type'>): string {
  return withSiteBase(`${formRouteByType[item.type]}?draft=${encodeURIComponent(item.id)}`);
}

const isEditingChangesRequested = computed(
  () => props.remoteDetail?.status === 'changes_requested',
);

const activeRevisionCode = computed(() =>
  props.remoteDetail ? formatShortTicketCode(props.remoteDetail.id) : '',
);

const effectiveSubmitLabel = computed(() => {
  if (isEditingChangesRequested.value && props.submitLabel === '提交后台审核') {
    return '提交修改（更新原工单）';
  }
  return props.submitLabel;
});

const openChangesRequestedList = ref<SubmissionListItem[]>([]);
let openChangesReqSeq = 0;

async function refreshOpenChangesRequested(): Promise<void> {
  if (
    !apiAvailable ||
    typeof window === 'undefined' ||
    session.status.value !== 'authenticated' ||
    isReviewOnly.value ||
    isEditingChangesRequested.value
  ) {
    openChangesRequestedList.value = [];
    return;
  }
  const hasDraftParam = new URLSearchParams(window.location.search).has('draft');
  if (hasDraftParam) {
    openChangesRequestedList.value = [];
    return;
  }
  const seq = ++openChangesReqSeq;
  try {
    const res = await useApi().request(ROUTES.submissions, {
      method: 'GET',
      query: { status: 'changes_requested', limit: 5 },
      schema: submissionsResponseSchema,
      passiveAuth: true,
    });
    if (seq !== openChangesReqSeq) return;
    openChangesRequestedList.value = res.items.filter(
      (item) => item.status === 'changes_requested' && item.id !== props.remoteDetail?.id,
    );
  } catch {
    if (seq === openChangesReqSeq) {
      openChangesRequestedList.value = [];
    }
  }
}

onMounted(() => {
  void refreshOpenChangesRequested();
});

watch(
  () =>
    [session.status.value, props.remoteDetail?.id ?? '', props.remoteDetail?.status ?? ''] as const,
  () => {
    void refreshOpenChangesRequested();
  },
);

const rewardDisplay = computed(() => {
  const tier = pointTiers[props.type];
  if (props.type === 'faq_guide') {
    return {
      rangeText: `+${tier.min} ~ +${pointTiers.major_guide.max} 贡献值`,
      note: '补充问答评定 +15 ~ +30 贡献值，体系完整的深度指南最高可评定 +100 贡献值',
    };
  }
  const noteByType: Record<Exclude<SubmissionType, 'faq_guide'>, string> = {
    course_material: '优质原创整理笔记与清晰试卷将由维护者评定高档奖励',
    event_entry: '信息准确、要素齐全的竞赛与开源活动词条将获高档奖励',
    page_revision: '依据公开正式通知完善核心章节内容将获高档奖励',
    quick_fix: '及时纠正错漏信息、过期时间或失效链接可累计贡献值',
  };
  return {
    rangeText: `+${tier.min} ~ +${tier.max} 贡献值`,
    note: noteByType[props.type],
  };
});

const saveStatusText = computed(() => {
  switch (props.saveState) {
    case 'dirty':
      return '正在自动暂存至本机…';
    case 'saved-local':
      return '已自动保存在本机草稿箱';
    case 'saving':
      return '正在同步草稿至服务器…';
    case 'saved-remote':
      return '草稿已安全保存至云端';
    case 'error':
      return '云端同步未完成，本机草稿已妥善保留';
    default:
      return '填写过程中将自动保存在本机，防刷新丢失';
  }
});

const errorCount = computed(() => Object.keys(props.errors).length);

watch(errorCount, (nextCount, prevCount) => {
  if (nextCount > 0 && nextCount !== prevCount) {
    void nextTick(() => {
      errorsSummaryRef.value?.focus();
    });
  }
});

function handleFormSubmit(): void {
  emit('submit');
  void nextTick(() => {
    if (Object.keys(props.errors).length > 0) {
      errorsSummaryRef.value?.focus();
    }
  });
}
</script>

<template>
  <div class="scs-form-shell">
    <slot name="header" />

    <section
      v-if="isReviewOnly"
      class="scs-card scs-form-shell__review-only"
      role="status"
      aria-label="专职审核账号提示"
    >
      <div class="scs-form-shell__review-only-copy">
        <span class="scs-tag scs-tag--brand">专职审核 · 不参与贡献</span>
        <h2 class="scs-form-shell__title">
          当前为专职全局超级管理员账号（仅用于内容与认领审核，不参与投稿或积分排行）
        </h2>
        <p class="scs-form-shell__subtitle">
          当前账号专用于知识库内容与历史提交认领审核，不支持创建或提交投稿草稿。如需投稿，请切换至你的个人共建账号。
        </p>
      </div>
      <div class="scs-form-shell__banner-actions">
        <a :href="withSiteBase('/review/')" class="scs-btn scs-btn--primary">前往内容审核台 →</a>
        <a :href="withSiteBase('/account/')" class="scs-btn scs-btn--secondary">我的账号</a>
      </div>
    </section>

    <template v-else>
      <!-- Mode A: Active in-place revision banner with reviewer noteToAuthor checklist -->
      <section
        v-if="isEditingChangesRequested && remoteDetail"
        class="scs-card scs-form-shell__revision-banner"
        :aria-labelledby="revisionHeadingId"
      >
        <div class="scs-form-shell__revision-top">
          <div class="scs-form-shell__revision-tags">
            <span class="scs-tag scs-tag--warning">退回修改 · 原单重交</span>
            <span class="scs-mono scs-form-shell__revision-code">{{ activeRevisionCode }}</span>
            <span class="scs-tag scs-tabular">
              第 v{{ remoteDetail.currentRevisionNo }} 版 → 提交后升为第 v{{
                remoteDetail.currentRevisionNo + 1
              }}
              版
            </span>
          </div>
          <a
            :href="withSiteBase(`/account/contribution?id=${encodeURIComponent(remoteDetail.id)}`)"
            class="scs-form-shell__revision-detail-link"
          >
            查看工单详情与时间线 →
          </a>
        </div>

        <h2 :id="revisionHeadingId" class="scs-form-shell__revision-title">
          请对照下方审核意见直接在当前原工单修改并重交（无需新建投稿）
        </h2>

        <div v-if="remoteDetail.latestReview?.noteToAuthor" class="scs-form-shell__revision-note">
          <span class="scs-form-shell__revision-note-label">维护者审核修改意见：</span>
          <p class="scs-form-shell__revision-note-text">
            {{ remoteDetail.latestReview.noteToAuthor }}
          </p>
        </div>
      </section>

      <!-- Mode B: Anti-duplicate warning when user opens blank new-submission page with open changes_requested tickets -->
      <div
        v-else-if="openChangesRequestedList.length > 0 && !authExpired"
        class="scs-card scs-form-shell__open-changes"
        role="status"
      >
        <div class="scs-form-shell__open-changes-copy">
          <strong>
            你当前有 {{ openChangesRequestedList.length }} 份退回待修改的工单 —
            若要按审核意见补充修改，请直接在原工单上继续编辑，无需新建重复投稿：
          </strong>
          <ul class="scs-form-shell__open-changes-list" role="list">
            <li
              v-for="item in openChangesRequestedList"
              :key="item.id"
              class="scs-form-shell__open-changes-item"
            >
              <span class="scs-mono">{{ formatShortTicketCode(item.id) }}</span>
              <span>《{{ item.title }}》</span>
              <a
                :href="editHrefForItem(item)"
                class="scs-btn scs-btn--primary scs-form-shell__open-changes-cta"
              >
                继续修改原退回工单 →
              </a>
            </li>
          </ul>
        </div>
      </div>

      <div
        v-if="restored"
        class="scs-form-shell__banner scs-form-shell__banner--restored"
        role="status"
      >
        <span>已恢复本机草稿，你可以继续编辑或重新开始。</span>
        <div class="scs-form-shell__banner-actions">
          <button
            type="button"
            class="scs-btn scs-btn--secondary"
            :disabled="busy"
            @click="emit('discard')"
          >
            放弃草稿
          </button>
        </div>
      </div>

      <div
        v-if="authExpired"
        class="scs-form-shell__banner scs-form-shell__banner--warning"
        role="alert"
      >
        <span>登录已过期，内容已保存在本机。请重新登录后继续提交。</span>
        <div class="scs-form-shell__banner-actions">
          <a :href="session.loginHref()" class="scs-btn scs-btn--primary">去登录并继续</a>
        </div>
      </div>

      <div
        v-if="conflict"
        class="scs-form-shell__banner scs-form-shell__banner--warning"
        role="alert"
      >
        <span>该草稿已在其他窗口更新，请选择如何处理版本冲突：</span>
        <div class="scs-form-shell__banner-actions">
          <button
            type="button"
            class="scs-btn scs-btn--secondary"
            :disabled="busy"
            @click="emit('reloadRemote')"
          >
            载入服务器版本
          </button>
          <button
            type="button"
            class="scs-btn scs-btn--primary"
            :disabled="busy"
            @click="emit('keepLocal')"
          >
            保留本机内容
          </button>
        </div>
      </div>

      <form :aria-labelledby="headingId" novalidate @submit.prevent="handleFormSubmit">
        <div class="scs-form-shell__grid">
          <div class="scs-card scs-form-shell__main">
            <div class="scs-form-shell__main-head">
              <h2 :id="headingId" class="scs-form-shell__title">{{ title }}</h2>
              <p v-if="subtitle" class="scs-form-shell__subtitle">{{ subtitle }}</p>
            </div>

            <FormErrors ref="errorsSummaryRef" :errors="errors" :field-labels="fieldLabels" />

            <slot />
          </div>

          <aside class="scs-card scs-form-shell__aside" aria-label="投稿激励与提交操作">
            <div class="scs-form-shell__aside-top">
              <div class="scs-form-shell__reward">
                <span class="scs-form-shell__reward-label">预计过审奖励</span>
                <strong class="scs-form-shell__reward-value">{{ rewardDisplay.rangeText }}</strong>
                <p class="scs-form-shell__reward-note">{{ rewardDisplay.note }}</p>
              </div>

              <slot name="aside">
                <ol class="scs-form-shell__tips">
                  <li>提交后进入学院维护者审核队列，通常 24 小时内处理</li>
                  <li>过审后自动更新全站检索并同步写入 Git 仓库留档</li>
                  <li>审核结果将通过站内通知与已绑定的 QQ 群机器人提醒</li>
                </ol>
              </slot>
            </div>

            <div class="scs-form-shell__footer">
              <div class="scs-form-shell__status" role="status">
                {{ saveStatusText }}
              </div>
              <AsyncButton
                type="submit"
                kind="primary"
                :pending="busy && saveState !== 'saving'"
                :disabled="busy"
                :cooldown="cooldown"
              >
                {{ effectiveSubmitLabel }}
              </AsyncButton>
              <AsyncButton
                type="button"
                kind="secondary"
                :pending="saveState === 'saving'"
                :disabled="busy"
                @click="emit('save')"
              >
                {{ saveLabel }}
              </AsyncButton>
            </div>
          </aside>
        </div>
      </form>
    </template>
  </div>
</template>

<style>
.scs-form-shell__review-only {
  padding: 24px;
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px 24px;
}

.scs-form-shell__review-only-copy {
  flex: 1 1 420px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.scs-form-shell__revision-banner {
  padding: 18px 20px;
  margin-bottom: 14px;
  border-color: var(--scs-warning-border);
  background: var(--scs-warning-bg);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.scs-form-shell__revision-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.scs-form-shell__revision-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-form-shell__revision-code {
  font-size: 13px;
  font-weight: 700;
  color: var(--scs-warning-text);
}

.scs-form-shell__revision-detail-link {
  font-size: 13px;
  font-weight: 560;
  color: var(--scs-brand) !important;
  text-decoration: none !important;
}

.scs-form-shell__revision-detail-link:hover {
  text-decoration: underline !important;
}

.scs-form-shell__revision-title {
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  font-size: 15.5px !important;
  font-weight: 650 !important;
  line-height: 1.45 !important;
  color: var(--scs-text-primary) !important;
}

.scs-form-shell__revision-note {
  padding: 12px 14px;
  border: 1px solid var(--scs-warning-border);
  border-radius: var(--scs-radius-control);
  background: var(--scs-bg-page);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.scs-form-shell__revision-note-label {
  font-size: 12.5px;
  font-weight: 640;
  color: var(--scs-warning-text);
}

.scs-form-shell__revision-note-text {
  margin: 0 !important;
  font-size: 13.5px !important;
  line-height: 1.65 !important;
  color: var(--scs-text-primary) !important;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.scs-form-shell__open-changes {
  padding: 16px 20px;
  margin-bottom: 14px;
  border-color: var(--scs-warning-border);
  background: var(--scs-warning-bg);
  color: var(--scs-text-primary);
  font-size: 13.5px;
  line-height: 1.6;
  display: flex;
  align-items: flex-start;
}

.scs-form-shell__open-changes-copy {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
}

.scs-form-shell__open-changes-list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.scs-form-shell__open-changes-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-form-shell__open-changes-cta {
  min-height: 32px !important;
  padding: 4px 12px !important;
  font-size: 12.5px !important;
}
</style>
