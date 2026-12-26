<script setup lang="ts">
import type { SubmissionType } from '@scswiki/shared/contracts/submissions';
import { withSiteBase } from '../../api/base';

defineProps<{
  current: SubmissionType;
}>();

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
        :class="{ 'is-active': tab.type === current }"
        :aria-current="tab.type === current ? 'page' : undefined"
      >
        {{ tab.label }}
      </a>
    </nav>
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
</style>
