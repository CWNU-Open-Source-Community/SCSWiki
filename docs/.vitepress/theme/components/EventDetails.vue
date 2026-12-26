<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase } from 'vitepress';
import { eventStatus, type EventInfo } from '../../events';
import { useEventClock } from '../useEventClock';
import EventArtwork from './EventArtwork.vue';
import ReaderIcon from './ReaderIcon.vue';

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
    <header class="event-guide-heading">
      <div>
        <strong>{{ event.scope === 'series' ? '常设活动指南' : '当届活动指南' }}</strong>
        <span role="status">{{ eventStatus(event, now) }}</span>
      </div>
      <div class="event-guide-actions">
        <a
          v-if="event.officialUrl"
          class="event-guide-official"
          :href="event.officialUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          官方网站<ReaderIcon name="external" />
        </a>
        <a :href="withBase('/events/')"><ReaderIcon name="prev" />返回活动目录</a>
      </div>
    </header>
    <div class="event-guide-body">
      <figure class="event-guide-cover">
        <EventArtwork :event="event" eager />
        <figcaption v-if="event.artwork">
          <a
            v-if="event.artwork.src"
            :href="withBase(event.artwork.src)"
            :aria-label="`查看${artworkLabels[event.artwork.kind]}原图（新窗口）`"
            target="_blank"
            rel="noreferrer"
          >
            {{ artworkLabels[event.artwork.kind] }}<ReaderIcon name="open" />
          </a>
          <span v-else>{{ artworkLabels[event.artwork.kind] }}</span>
          {{ event.artwork.source }}
        </figcaption>
      </figure>
      <div>
        <dl>
          <div v-for="[label, value] in fields" :key="label">
            <dt>{{ label }}</dt>
            <dd>{{ value }}</dd>
          </div>
        </dl>
        <p v-if="event.aliases?.length" class="event-guide-aliases">
          简称与检索词　{{ event.aliases.join(' / ') }}
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.event-guide-profile {
  container-type: inline-size;
  margin: 18px 0 30px;
  padding: 10px clamp(14px, 1.5vw, 22px) 15px;
  background: var(--inside-bg);
  border-radius: 18px;
  overflow-wrap: anywhere;
}

.event-guide-heading,
.event-guide-heading div,
.event-guide-profile a {
  display: flex;
  align-items: center;
}

.event-guide-heading {
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 2px 10px;
  border-bottom: 1px solid var(--inside-line);
  padding-bottom: 6px;
  font-size: 0.875rem;
}

.event-guide-heading div {
  gap: 10px;
  min-height: 36px;
}

.event-guide-heading strong {
  font-size: 1rem;
  font-weight: 600;
}

.event-guide-heading span {
  color: var(--inside-accent);
  border-inline-start: 1px solid var(--inside-line);
  padding-inline-start: 10px;
  line-height: 1.2;
}

.event-guide-profile a {
  width: fit-content;
  gap: 4px;
  text-decoration: none;
  min-height: 36px;
  color: var(--inside-accent);
}

.event-guide-profile a:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}

.event-guide-actions {
  flex-wrap: wrap;
  gap: 8px 14px;
}

.event-guide-profile .event-guide-official {
  min-height: 32px;
  padding: 2px 12px;
  border-radius: 999px;
  background: var(--inside-soft);
  border: 1px solid color-mix(in srgb, var(--inside-accent) 26%, var(--inside-line));
  font-weight: 560;
}

.event-guide-profile .event-guide-official:hover {
  text-decoration: none;
  color: var(--inside-deep);
  background: color-mix(in srgb, var(--inside-accent) 10%, var(--inside-soft));
}

.event-guide-profile svg {
  width: 14px;
  height: 14px;
}

.event-guide-body {
  display: grid;
  grid-template-columns: 25% minmax(0, 1fr);
  gap: clamp(18px, 3cqw, 28px);
  padding-block: 18px;
}

.event-guide-cover {
  margin: 0;
  min-width: 0;
}

.event-guide-cover figcaption,
.event-guide-profile .event-guide-aliases {
  margin: 0;
  font-size: 0.84375rem;
  color: var(--inside-muted);
  line-height: 1.65;
}

.event-guide-cover figcaption {
  margin-top: 6px;
}

.event-guide-cover figcaption span {
  display: block;
  font-weight: 530;
  color: var(--inside-deep);
}

.event-guide-cover figcaption a {
  min-height: 26px;
}

.event-guide-body dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 20px;
  margin: 0;
}

.event-guide-body dt {
  color: var(--inside-muted);
  font-size: 0.84375rem;
  line-height: 1.5;
  font-weight: 450;
}

.event-guide-body dd {
  margin: 3px 0 0;
  color: var(--inside-ink);
  font-size: 0.96875rem;
  font-weight: 550;
  line-height: 1.6;
}

.event-guide-profile .event-guide-aliases {
  margin-top: 14px;
}

@container (max-width: 550px) {
  .event-guide-body {
    grid-template-columns: minmax(0, 1fr);
    gap: 14px;
    padding-block: 12px;
  }

  .event-guide-cover {
    display: grid;
    grid-template-columns: min(34%, 134px) minmax(0, 1fr);
    align-items: center;
    gap: 14px;
  }

  .event-guide-cover figcaption {
    margin: 0;
  }

  .event-guide-body dl {
    grid-template-columns: minmax(0, 1fr);
    gap: 8px;
  }

  .event-guide-body dl > div {
    display: grid;
    grid-template-columns: 4em minmax(0, 1fr);
    align-items: baseline;
    gap: 6px;
  }

  .event-guide-body dd {
    margin: 0;
  }
}

@container (max-width: 320px) {
  .event-guide-heading strong {
    font-size: 0.90625rem;
  }
  .event-guide-heading div {
    gap: 6px;
  }
  .event-guide-heading span {
    padding-inline-start: 6px;
  }
  .event-guide-heading {
    font-size: 0.8125rem;
  }
}
</style>
