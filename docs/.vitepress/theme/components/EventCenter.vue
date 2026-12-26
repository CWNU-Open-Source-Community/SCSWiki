<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { data as events } from '../../events.data';
import { eventKinds, eventStatus, filterEvents } from '../../events';
import { useEventClock } from '../useEventClock';
import EventArtwork from './EventArtwork.vue';
import EventHeaderArt from './EventHeaderArt.vue';
import ReaderIcon from './ReaderIcon.vue';
import GuideIcon from '../home/GuideIcon.vue';
import SelectionMarker from '../home/SelectionMarker.vue';

const query = ref('');
const kind = ref('');
const status = ref('');
const beginner = ref(false);
const archive = ref(false);
const topic = ref('');
const pageSize = 12;
const limit = ref(pageSize);
const catalogButton = ref<HTMLButtonElement>();
const firstCategory = ref<HTMLButtonElement>();
const list = ref<HTMLDivElement>();
const topics = [...new Set(events.map((event) => event.topic).filter(Boolean))].sort();
const statuses = [
  '待核验',
  '长期开放',
  '报名中',
  '报名已截止',
  '即将开始',
  '进行中',
  '时间待确认',
  '查看当届通知',
];
const records = [
  { title: '赛事名称与历史别称', section: '关键名称修正与容易混淆的关系' },
  { title: '往届资料与适用范围', section: '本次收录与证据目录' },
  { title: '往届赛程与规则变化', section: '当届变化与时间信息' },
  { title: '资料冲突与待核验事项', section: '证据冲突、缺口与后续核验' },
];
const resources = [
  { title: '竞赛学习指南', url: '/competitions/', icon: 'award' },
  { title: '算法竞赛入门', url: '/competitions/algorithm', icon: 'code' },
  { title: 'Git 入门', url: '/development/git-basics', icon: 'branch' },
  { title: 'SCSWiki 开源共建', url: '/events/wiki-contribution', icon: 'book' },
  { title: '贡献指南', url: '/about/contribute', icon: 'users' },
];

watch([query, kind, status, beginner, archive, topic], () => {
  limit.value = pageSize;
});
const now = useEventClock();
const visible = computed(() =>
  filterEvents(
    events,
    {
      query: query.value,
      kind: kind.value,
      status: status.value,
      beginner: beginner.value,
      archive: archive.value,
      topic: topic.value,
    },
    now.value,
  ),
);
const inPeriod = computed(() =>
  events.filter((event) => (eventStatus(event, now.value) === '已结束') === archive.value),
);
const emptyArchive = computed(() => archive.value && !inPeriod.value.length);
const allPending = computed(
  () =>
    !archive.value &&
    inPeriod.value.length > 0 &&
    inPeriod.value.every((item) => eventStatus(item, now.value) === '待核验'),
);
const count = (category: string) =>
  inPeriod.value.filter((event) => event.kind === category).length;
const hasFilters = computed(
  () => query.value || kind.value || status.value || beginner.value || topic.value,
);
function reset() {
  query.value = '';
  kind.value = '';
  status.value = '';
  beginner.value = false;
  topic.value = '';
  firstCategory.value?.focus();
}
function switchArchive(value: boolean) {
  if (value === archive.value) return;
  archive.value = value;
  status.value = '';
  if (!value) catalogButton.value?.focus();
}
async function loadMore(event: MouseEvent) {
  const firstNew = limit.value;
  limit.value += pageSize;
  if (event.detail === 0) {
    await nextTick();
    list.value?.children[firstNew]?.querySelector('a')?.focus();
  }
}
</script>

<template>
  <main id="explore" class="events-page" aria-labelledby="events-title">
    <div class="events-wrap">
      <header class="events-heading">
        <h1 id="events-title">活动与竞赛</h1>
        <div class="events-view-switch" role="group" aria-label="活动时间范围">
          <SelectionMarker :selected="archive ? 'archive' : 'current'" />
          <button ref="catalogButton" :aria-pressed="!archive" @click="switchArchive(false)">
            活动目录
          </button>
          <button :aria-pressed="archive" @click="switchArchive(true)">历史归档</button>
        </div>
      </header>
      <section class="events-explore" :aria-label="archive ? '历史归档' : '活动目录'">
        <div v-if="!emptyArchive" class="events-filter-panel">
          <div class="events-filter-top">
            <div class="events-tabs" role="group" aria-label="活动分类">
              <SelectionMarker :selected="kind + (archive ? '-archive' : '')" />
              <button ref="firstCategory" :aria-pressed="!kind" @click="kind = ''">
                全部 <span>{{ inPeriod.length }}</span>
              </button>
              <button
                v-for="category in eventKinds"
                :key="category"
                :aria-pressed="kind === category"
                @click="kind = category"
              >
                {{ category }} <span>{{ count(category) }}</span>
              </button>
            </div>
            <label class="events-search">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="7" />
                <path d="m16 16 5 5" />
              </svg>
              <input
                v-model="query"
                type="search"
                aria-label="搜索活动"
                placeholder="搜索名称、简称或关键词"
              />
            </label>
          </div>
          <div class="events-filter-bottom">
            <label class="events-choice">
              <select v-model="topic" aria-label="实践方向">
                <option value="">全部方向</option>
                <option v-for="direction in topics" :key="direction" :value="direction">
                  {{ direction }}
                </option>
              </select>
              <ReaderIcon name="next" />
            </label>
            <label v-if="!archive" class="events-choice">
              <select v-model="status" aria-label="活动状态">
                <option value="">全部状态</option>
                <option v-for="state in statuses" :key="state">{{ state }}</option>
              </select>
              <ReaderIcon name="next" />
            </label>
            <label class="events-checkbox">
              <input v-model="beginner" type="checkbox" />新手友好
            </label>
            <button v-if="hasFilters && visible.length" class="events-reset" @click="reset">
              重置筛选
            </button>
            <span id="explore-title" class="events-result" role="status">
              共 {{ visible.length }} 个{{ archive ? '往期' : '' }}活动
            </span>
          </div>
          <p v-if="!archive" class="events-source-note">
            <span
              >{{
                allPending ? '目录内活动均待核验，' : ''
              }}报名资格与日期以主办方通知为准。<template v-if="beginner"
                >新手友好为本站建议。</template
              ></span
            >
            <a :href="withBase('/events/research')">收录与核验依据<ReaderIcon name="next" /></a>
          </p>
        </div>
        <div v-if="visible.length" ref="list" class="events-list">
          <article
            v-for="(event, index) in visible.slice(0, limit)"
            :key="event.url"
            class="event-card"
          >
            <a :href="withBase(event.url)">
              <EventArtwork :event="event" :eager="index < 4" />
              <div class="event-card-body">
                <div class="event-card-meta">
                  <span>{{ kind && event.topic ? event.topic : event.kind }}</span>
                  <span v-if="event.beginner">新手友好</span>
                  <span v-if="archive || !allPending">{{ eventStatus(event, now) }}</span>
                  <span v-if="event.officialUrl">官网直达</span>
                </div>
                <h2 :id="'event-title-' + index">{{ event.title }}</h2>
                <p class="event-description">{{ event.description }}</p>
                <div class="event-card-info">
                  <span>{{ event.tags.join(' · ') }}</span>
                  <span>{{ event.schedule }}</span>
                </div>
              </div>
              <ReaderIcon name="next" />
            </a>
          </article>
        </div>
        <div v-else class="events-empty" role="status">
          <ReaderIcon :name="emptyArchive ? 'archive' : 'view'" />
          <h2>{{ emptyArchive ? '暂无归档活动' : '没有匹配的活动' }}</h2>
          <template v-if="emptyArchive">
            <p>已确认结束的活动会收录在这里。待核验的往届资料仍可在目录中检索。</p>
            <div>
              <button class="events-button" @click="switchArchive(false)">返回活动目录</button>
              <a :href="withBase('/events/research')">查看收录记录<ReaderIcon name="next" /></a>
            </div>
          </template>
          <template v-else-if="hasFilters">
            <p>请尝试其他关键词或实践方向。</p>
            <button class="events-button" @click="reset">清除筛选</button>
          </template>
          <button v-else class="events-button" @click="switchArchive(true)">查看历史归档</button>
        </div>
        <nav v-if="emptyArchive" class="events-records" aria-label="历史资料">
          <h2>历史资料</h2>
          <a
            v-for="record in records"
            :key="record.section"
            :href="withBase('/events/research#' + record.section)"
          >
            {{ record.title }}<ReaderIcon name="next" />
          </a>
        </nav>
        <div v-if="visible.length > limit" class="events-load-more">
          <button class="events-button" @click="loadMore">
            加载更多活动（{{ limit }} / {{ visible.length }}）<ReaderIcon name="next" />
          </button>
        </div>
      </section>
      <aside class="events-resources" aria-label="实践准备资料">
        <EventHeaderArt />
        <h2>实践指南</h2>
        <nav class="events-learning" aria-label="实践指南">
          <a v-for="link in resources" :key="link.url" :href="withBase(link.url)">
            <GuideIcon :icon="link.icon" />{{ link.title }}<ReaderIcon name="next" />
          </a>
        </nav>
        <a class="events-button" :href="withBase('/contribute/event')">
          <ReaderIcon name="plus" />提交活动
        </a>
        <a class="events-contribute-note" :href="withBase('/events/contribute')"
          >活动收录说明<ReaderIcon name="next"
        /></a>
      </aside>
    </div>
  </main>
</template>

<style src="../events.css"></style>
<style scoped>
.events-contribute-note {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  min-height: 44px;
  margin-top: 4px;
  color: var(--inside-muted);
  font-size: 0.84375rem;
  font-weight: 500;
}
.events-contribute-note:hover {
  color: var(--inside-accent);
}
.events-contribute-note :deep(svg) {
  width: 14px;
  height: 14px;
  flex: none;
}
</style>
