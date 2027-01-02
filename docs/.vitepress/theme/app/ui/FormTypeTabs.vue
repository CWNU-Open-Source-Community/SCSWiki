<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { useRouter } from 'vitepress';
import type { SubmissionDetail } from '@scswiki/shared/contracts/submission-endpoints';
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import { withSiteBase } from '../../api/base';

export type ActiveDraftSummary = {
  readonly id: string;
  readonly status: SubmissionDetail['status'];
  readonly title: string;
  readonly currentRevisionNo: number;
};

const props = withDefaults(
  defineProps<{
    current: SubmissionType;
    activeDraft?: ActiveDraftSummary | null;
  }>(),
  {
    activeDraft: null,
  },
);

const tabs: ReadonlyArray<{
  type: SubmissionType;
  label: string;
  path: string;
}> = [
  { type: 'course_material', label: '补充课程资料', path: '/contribute/material' },
  { type: 'event_entry', label: '竞赛与活动', path: '/contribute/event' },
  { type: 'page_revision', label: '修订现有词条', path: '/contribute/revise' },
  { type: 'faq_guide', label: '新建导学 / FAQ', path: '/contribute/faq' },
  { type: 'quick_fix', label: '快速纠错', path: '/contribute/fix' },
];

const uid = useId();
const router = useRouter();
const dialogTitleId = `scs-tab-switch-title-${uid}`;
const confirmDialogEl = ref<HTMLDialogElement | null>(null);
const pendingTab = ref<{ label: string; href: string } | null>(null);

const isChangesRequestedDraft = computed(() => props.activeDraft?.status === 'changes_requested');
const activeTicketCode = computed(() => {
  const id = props.activeDraft?.id ?? '';
  const suffix =
    id
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase()
      .slice(-6) || '000000';
  return `#SUB-${suffix}`;
});

function handleTabClick(
  tab: { type: SubmissionType; label: string; path: string },
  event: MouseEvent,
): void {
  if (!isChangesRequestedDraft.value || tab.type === props.current) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
    return;
  }
  event.preventDefault();
  pendingTab.value = {
    label: tab.label,
    href: withSiteBase(tab.path),
  };
  const dlg = confirmDialogEl.value;
  if (dlg && !dlg.open) {
    if (typeof dlg.showModal === 'function') {
      dlg.showModal();
    } else {
      dlg.setAttribute('open', '');
    }
  }
}

function closeSwitchDialog(): void {
  const dlg = confirmDialogEl.value;
  if (dlg?.open) {
    if (typeof dlg.close === 'function') {
      dlg.close();
    } else {
      dlg.removeAttribute('open');
    }
  }
  pendingTab.value = null;
}

function confirmSwitchToNewTab(): void {
  const targetHref = pendingTab.value?.href;
  closeSwitchDialog();
  if (targetHref) {
    void router.go(targetHref);
  }
}
</script>

<template>
  <div class="scs-form-tabs" data-scs-own-header>
    <div class="scs-form-tabs__head">
      <div class="scs-form-tabs__title-group">
        <a :href="withSiteBase('/contribute/')" class="scs-form-tabs__back">参与共建</a>
        <span class="scs-form-tabs__sep" aria-hidden="true">/</span>
        <span class="scs-form-tabs__lead">参与共建 · 补充与修订知识库</span>
      </div>
      <p class="scs-form-tabs__sub">无需使用 Git，提交后由学院维护者审核入库</p>
    </div>

    <nav class="scs-segmented scs-form-tabs__track" aria-label="预设投稿类型切换">
      <a
        v-for="tab in tabs"
        :key="tab.type"
        :href="withSiteBase(tab.path)"
        class="scs-segmented__item scs-form-tabs__item"
        :class="{
          'is-active': tab.type === current,
          'vp-raw': isChangesRequestedDraft && tab.type !== current,
        }"
        :aria-current="tab.type === current ? 'page' : undefined"
        @click="handleTabClick(tab, $event)"
      >
        {{ tab.label }}
      </a>
    </nav>

    <dialog
      ref="confirmDialogEl"
      class="scs-form-tabs__dialog"
      :aria-labelledby="dialogTitleId"
      @close="pendingTab = null"
    >
      <div class="scs-form-tabs__dialog-card">
        <h1 :id="dialogTitleId" class="scs-form-tabs__dialog-title">
          确定离开原退回工单并新建其他类型投稿？
        </h1>
        <p class="scs-form-tabs__dialog-body">
          你当前正在修改退回工单 <strong class="scs-mono">{{ activeTicketCode }}</strong>
          <template v-if="activeDraft?.title">（《{{ activeDraft.title }}》）</template>。切换到「{{
            pendingTab?.label
          }}」将脱离原工单并打开空白新建页；若只是按审核意见完善原稿，请留在当前页直接修改提交。
        </p>
        <div class="scs-form-tabs__dialog-actions">
          <button
            type="button"
            class="scs-btn scs-btn--primary"
            autofocus
            @click="closeSwitchDialog"
          >
            留在原工单继续修改
          </button>
          <button type="button" class="scs-btn scs-btn--secondary" @click="confirmSwitchToNewTab">
            仍切换并新建其他投稿
          </button>
        </div>
      </div>
    </dialog>
  </div>
</template>

<style scoped>
.scs-form-tabs {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.scs-form-tabs__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 16px;
}

.scs-form-tabs__title-group {
  display: inline-flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.scs-form-tabs__back {
  color: var(--scs-brand) !important;
  font-size: 13.5px;
  font-weight: 550;
  text-decoration: none !important;
}

.scs-form-tabs__back:hover {
  text-decoration: underline !important;
}

.scs-form-tabs__sep {
  color: var(--scs-text-subtle);
  font-size: 13px;
}

.scs-form-tabs__lead {
  color: var(--scs-text-primary);
  font-size: 16px;
  font-weight: 640;
  line-height: 1.35;
}

.scs-form-tabs__sub {
  margin: 0 !important;
  color: var(--scs-text-subtle) !important;
  font-size: 13px !important;
  line-height: 1.45 !important;
}

/* Nested Radii Formula: Track R = 10px, border 1px + padding 3px => d = 4px => Item r = 6px */
.scs-form-tabs__track {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  width: 100%;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-track);
  background: var(--scs-bg-soft);
}

.scs-form-tabs__item {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: var(--scs-radius-track-item);
  text-align: center;
  white-space: nowrap;
}

@media (max-width: 760px) {
  .scs-form-tabs__track {
    grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
  }

  .scs-form-tabs__item {
    min-height: 44px;
    white-space: normal;
  }
}

.scs-form-tabs__dialog {
  padding: 0;
  border: 1px solid var(--scs-line);
  border-radius: var(--scs-radius-panel);
  background: var(--scs-bg-page);
  color: var(--scs-text-primary);
  max-width: min(460px, calc(100vw - 32px));
  box-shadow: 0 18px 40px rgba(15, 23, 42, 0.2);
}

.scs-form-tabs__dialog:modal {
  overscroll-behavior: contain;
}

.scs-form-tabs__dialog::backdrop {
  background: rgba(15, 23, 42, 0.45);
  overflow: hidden;
  overscroll-behavior: contain;
}

.scs-form-tabs__dialog-card {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.scs-form-tabs__dialog-title {
  margin: 0 !important;
  font-size: 17px !important;
  font-weight: 650 !important;
  line-height: 1.4 !important;
  color: var(--scs-text-primary) !important;
}

.scs-form-tabs__dialog-body {
  margin: 0 !important;
  font-size: 13.5px !important;
  line-height: 1.65 !important;
  color: var(--scs-text-secondary) !important;
}

.scs-form-tabs__dialog-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 4px;
}
</style>
