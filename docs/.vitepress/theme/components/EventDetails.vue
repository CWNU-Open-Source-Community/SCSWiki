<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase } from 'vitepress';
import { eventStatus, type EventInfo } from '../../events';
import { useEventClock } from '../useEventClock';
import EventArtwork from './EventArtwork.vue';

const { frontmatter } = useData();
const event = computed(() => frontmatter.value.event as EventInfo);
const now = useEventClock();
const fields = computed(() => [
  ['参与形式', event.value.overview?.format ?? event.value.kind],
  ['主要内容', event.value.overview?.focus ?? event.value.tags.join('、')],
  ['建议基础', event.value.overview?.preparation ?? '按所选方向准备'],
  ['学习成果', event.value.overview?.deliverable ?? '参与记录与复盘'],
]);
const artworkLabels = {
  'official-mark': '官方标识',
  'official-visual': '官方主视觉',
  'project-mark': '所属项目 / 系列标识',
  theme: '本站主题图示',
};
</script>

<template>
  <section class="event-guide-profile" aria-label="活动信息">
    <figure class="event-guide-cover">
      <EventArtwork :event="event" eager />
      <figcaption v-if="event.artwork">
        <span>{{ artworkLabels[event.artwork.kind] }}</span>
        {{ event.artwork.source }}
      </figcaption>
    </figure>
    <div class="event-guide-facts">
      <div class="event-guide-status">
        <span>{{ event.scope === 'series' ? '常设活动指南' : '当届活动指南' }}</span>
        <span :class="{ pending: event.reviewRequired }">{{ eventStatus(event, now) }}</span>
      </div>
      <dl>
        <div v-for="[label, value] in fields" :key="label">
          <dt>{{ label }}</dt>
          <dd>{{ value }}</dd>
        </div>
      </dl>
      <p v-if="event.aliases?.length" class="event-guide-aliases">
        简称与检索词：{{ event.aliases.join(' / ') }}
      </p>
    </div>
    <p class="event-guide-note">
      建议基础与学习产出由本站整理；参赛资格、报名和评审规则以主办方当届通知为准。
      <a :href="withBase('/events/')">返回活动目录 →</a>
    </p>
  </section>
</template>

<style scoped>
.event-guide-profile {
  display: grid;
  grid-template-columns: minmax(180px, 1fr) minmax(0, 1.7fr);
  gap: 24px;
  padding: 20px;
  margin: 20px 0 32px;
  border: 1px solid var(--scs-line);
  border-radius: 12px;
  background: var(--scs-soft-bg);
}
.event-guide-cover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  min-width: 0;
}
.event-guide-cover :deep(.event-artwork) {
  border: 1px solid var(--scs-line);
}
.event-guide-cover figcaption {
  color: var(--scs-subtle);
  font-size: 12px;
  line-height: 1.6;
}
.event-guide-cover figcaption span {
  display: block;
  color: var(--scs-text);
  font-weight: 600;
  margin-bottom: 2px;
}
.event-guide-facts {
  min-width: 0;
}
.event-guide-status {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.event-guide-status span {
  background: var(--vp-c-bg);
  border: 1px solid var(--scs-line);
  border-radius: 999px;
  color: var(--scs-muted);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  padding: 3px 10px;
}
.event-guide-status .pending {
  background: var(--scs-warning-bg);
  border-color: color-mix(in srgb, var(--scs-warning-border), transparent 45%);
  color: var(--scs-warning-text);
}
dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 20px;
  margin: 18px 0;
}
dt {
  color: var(--scs-subtle);
  font-size: 12px;
  font-weight: 500;
}
dd {
  color: var(--scs-text);
  margin: 4px 0 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.event-guide-aliases,
.event-guide-note {
  margin: 0;
  color: var(--scs-muted);
  font-size: 13px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.event-guide-note {
  grid-column: 1 / -1;
  padding-top: 14px;
  border-top: 1px solid var(--scs-line);
}
.event-guide-note a {
  white-space: nowrap;
}
@media (max-width: 600px) {
  .event-guide-profile {
    grid-template-columns: 1fr;
    gap: 18px;
    padding: 16px;
  }
  .event-guide-cover {
    gap: 8px;
  }
}
</style>
