<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import ReaderIcon from './ReaderIcon.vue';
import electiveData from '../../data/electives-2026-2027-1.json';

type Course = {
  number: number;
  name: string;
  code: string;
  credits: number | string;
  platform: string;
  platformName: string;
  school: string;
  teacher: string;
  description: string;
  campus: string;
  type: string;
  url: string;
};

const allOption = '全部';
const courses = electiveData.courses as Course[];
const query = ref('');
const typeFilter = ref(allOption);
const campusFilter = ref(allOption);

function clearFilters() {
  query.value = '';
  typeFilter.value = allOption;
  campusFilter.value = allOption;
}

function unique(values: string[]) {
  return Array.from(new Set(values.filter(Boolean))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

const typeOptions = computed(() => [allOption, ...unique(courses.map((course) => course.type))]);
const campusOptions = computed(() => [
  allOption,
  ...unique(courses.map((course) => course.campus)),
]);

const onlineCount = computed(() => courses.filter((course) => course.type === '线上').length);
const offlineCount = computed(() => courses.filter((course) => course.type === '线下').length);
const hasCourseUrls = computed(() => courses.some((course) => course.url));
const downloadUrl = computed(() =>
  electiveData.localDownloadPath
    ? withBase(electiveData.localDownloadPath)
    : electiveData.attachmentUrl,
);

const filteredCourses = computed(() => {
  const keyword = query.value.trim().toLowerCase();

  return courses.filter((course) => {
    const matchesType = typeFilter.value === allOption || course.type === typeFilter.value;
    const matchesCampus = campusFilter.value === allOption || course.campus === campusFilter.value;
    const text = [
      course.name,
      course.code,
      course.platform,
      course.platformName,
      course.school,
      course.teacher,
      course.campus,
      course.description,
    ]
      .join(' ')
      .toLowerCase();

    return matchesType && matchesCampus && (!keyword || text.includes(keyword));
  });
});
</script>

<template>
  <section class="elective-course-panel" aria-labelledby="elective-course-title">
    <div class="elective-course-panel__header">
      <div>
        <p class="elective-course-panel__kicker">{{ electiveData.term }}</p>
        <h2 id="elective-course-title">通识教育选修课开课信息</h2>
        <p>
          课程清单来自<a :href="electiveData.sourceUrl" target="_blank" rel="noreferrer"
            >教务处选课通知</a
          >附件 1。请在教务系统核对开课情况、时间地点和最终名单。
        </p>
        <p v-if="electiveData.dataNotice">{{ electiveData.dataNotice }}</p>
      </div>
      <a
        class="elective-course-panel__download"
        :href="downloadUrl"
        target="_blank"
        rel="noreferrer"
      >
        <ReaderIcon name="download" />下载原表 XLSX
      </a>
    </div>

    <div class="elective-course-controls">
      <label>
        <span>搜索</span>
        <input v-model="query" type="search" placeholder="课程、代码、学校或负责人" />
      </label>
      <label>
        <span>授课类型</span>
        <select v-model="typeFilter">
          <option v-for="option in typeOptions" :key="option" :value="option">
            {{ option }}
          </option>
        </select>
      </label>
      <label>
        <span>校区</span>
        <select v-model="campusFilter">
          <option v-for="option in campusOptions" :key="option" :value="option">
            {{ option }}
          </option>
        </select>
      </label>
    </div>

    <p class="elective-course-panel__result" role="status">
      <template v-if="query || typeFilter !== allOption || campusFilter !== allOption">
        匹配 {{ filteredCourses.length }} 门，共 {{ courses.length }} 门
        <button type="button" @click="clearFilters">清除筛选</button>
      </template>
      <template v-else
        >共 {{ courses.length }} 门课程，线上 {{ onlineCount }} 门，线下
        {{ offlineCount }} 门</template
      >
    </p>

    <div v-if="filteredCourses.length > 0" class="elective-course-table-wrap">
      <table class="elective-course-table">
        <thead>
          <tr>
            <th>课程</th>
            <th>代码 / 学分</th>
            <th>类型</th>
            <th>平台 / 开课学校</th>
            <th>校区</th>
            <th>课程简介</th>
            <th v-if="hasCourseUrls">入口</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="course in filteredCourses" :key="course.number">
            <td>
              <strong>{{ course.name || '（原表未填写）' }}</strong>
              <span v-if="!course.name" class="elective-course-table__muted"
                >官方附件未填写课程名称</span
              >
              <span
                v-else-if="course.platformName && course.platformName !== course.name"
                class="elective-course-table__muted"
                >平台课程：{{ course.platformName }}</span
              >
            </td>
            <td>
              <span>{{ course.code || '未填写' }}</span>
              <span class="elective-course-table__muted">{{ course.credits }} 学分</span>
            </td>
            <td>
              <span class="elective-course-table__tag">{{ course.type }}</span>
            </td>
            <td>
              <span>{{ course.platform || '线下课程' }}</span>
              <span class="elective-course-table__muted">{{
                course.school || '本校线下开课'
              }}</span>
            </td>
            <td>{{ course.campus || '未填写' }}</td>
            <td>
              <details class="elective-course-desc">
                <summary>查看简介</summary>
                <p>{{ course.description || '官方附件未填写课程简介。' }}</p>
              </details>
            </td>
            <td v-if="hasCourseUrls">
              <a v-if="course.url" :href="course.url" target="_blank" rel="noreferrer">课程页</a>
              <span v-else class="elective-course-table__muted">无线上入口</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <p v-else class="elective-course-panel__empty">没有匹配的课程。换个关键词或筛选条件试试。</p>
  </section>
</template>

<style scoped>
.elective-course-panel {
  background: var(--scs-surface);
  border: 1px solid var(--scs-line);
  border-radius: 20px;
  container-type: inline-size;
  margin: 22px 0 30px;
  overflow: hidden;
}

.elective-course-panel__header {
  align-items: flex-start;
  background: var(--inside-bg);
  border-bottom: 1px solid var(--inside-line);
  display: flex;
  gap: 16px;
  justify-content: space-between;
  padding: 18px;
}

.elective-course-panel__header h2 {
  border: 0;
  font-size: clamp(20px, 2.12cqw, 26px);
  line-height: 1.4;
  color: var(--inside-ink);
  margin: 0;
  padding: 0;
}

.elective-course-panel__header p {
  color: var(--scs-muted);
  font-size: 13.5px;
  margin: 8px 0 0;
}

.elective-course-panel__kicker {
  color: var(--scs-active) !important;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  margin: 0 0 6px !important;
}

.elective-course-panel__download {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 42px;
  background: var(--inside-paper);
  border: 1px solid var(--inside-line);
  border-radius: 24px;
  color: var(--inside-accent);
  flex: 0 0 auto;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 16px;
  text-decoration: none;
  transition:
    border-color 150ms ease,
    background-color 150ms ease;
}

.elective-course-panel__download:hover {
  background: var(--vp-c-brand-soft);
  border-color: var(--scs-active);
}

.elective-course-controls {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(220px, 1fr) minmax(130px, 200px) minmax(130px, 200px);
  padding: 16px 18px;
}

.elective-course-controls label {
  color: var(--scs-muted);
  display: grid;
  font-size: 12.5px;
  font-weight: 600;
  min-width: 0;
  gap: 6px;
}

.elective-course-controls input,
.elective-course-controls select {
  background: var(--inside-paper);
  border: 1px solid var(--inside-line);
  border-radius: 22px;
  color: var(--inside-ink);
  font: inherit;
  font-size: 15px;
  font-weight: 450;
  min-height: 44px;
  min-width: 0;
  width: 100%;
  padding: 6px 16px;
  transition: border-color 150ms ease;
}

.elective-course-controls select {
  appearance: auto;
  cursor: pointer;
}
.elective-course-controls input:focus,
.elective-course-controls select:focus {
  border-color: var(--scs-active);
  outline: 3px solid var(--vp-c-brand-soft);
}

.elective-course-panel__result,
.elective-course-panel__empty {
  color: var(--scs-muted);
  font-size: 13px;
  margin: 0;
  padding: 0 18px 16px;
}

.elective-course-table-wrap {
  border-top: 1px solid var(--scs-line);
  overflow: auto;
  max-height: min(76svh, 820px);
  scrollbar-color: var(--scs-line-strong) transparent;
}

.elective-course-table {
  border: 0;
  border-radius: 0;
  margin: 0;
  min-width: 860px;
  overflow: visible;
}

.elective-course-table th,
.elective-course-table td {
  vertical-align: top;
  overflow-wrap: anywhere;
}

.elective-course-table td:nth-child(1) {
  width: 220px;
}

.elective-course-table td:nth-child(4) {
  width: 190px;
}

.elective-course-table td:nth-child(6) {
  width: 195px;
}

.elective-course-table strong,
.elective-course-table span {
  display: block;
}

.elective-course-table__muted {
  color: var(--scs-muted);
  font-size: 13px;
  margin-top: 4px;
}

.elective-course-table__tag {
  color: var(--scs-muted);
  white-space: nowrap;
}
.elective-course-table th {
  background: var(--inside-bg);
  font-size: 14px;
  color: var(--inside-deep);
  white-space: nowrap;
  position: sticky;
  top: 0;
  z-index: 1;
}
.elective-course-panel__result button {
  color: var(--scs-active);
  font-weight: 600;
  margin-left: 12px;
}
.elective-course-desc summary {
  color: var(--scs-active);
  cursor: pointer;
  font-weight: 700;
}

.elective-course-desc p {
  color: var(--scs-text);
  margin: 8px 0 0;
}

@container (max-width: 700px) {
  .elective-course-panel__header {
    display: grid;
  }

  .elective-course-panel__download {
    justify-self: start;
  }

  .elective-course-controls {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding: 12px;
    gap: 8px;
  }
  .elective-course-controls label:first-child {
    grid-column: 1/-1;
  }
  .elective-course-controls :is(input, select) {
    font-size: 16px;
  }
  .elective-course-panel__header {
    padding: 14px 12px;
    gap: 12px;
  }
  .elective-course-table-wrap {
    max-height: none;
  }
  .elective-course-table {
    min-width: 0;
    width: 100%;
    display: block;
  }
  .elective-course-table thead {
    clip-path: inset(50%);
    height: 1px;
    overflow: hidden;
    position: absolute;
    width: 1px;
  }
  .elective-course-table tbody {
    display: block;
  }
  .elective-course-table tbody tr {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: baseline;
    gap: 6px 10px;
    padding: 16px 12px;
  }
  .vp-doc .elective-course-table tbody tr td {
    padding: 0;
    width: auto;
    border: 0;
    font-size: 14px;
  }
  .elective-course-table td:first-child {
    grid-column: 1 / -1;
  }
  .elective-course-table td:nth-child(2) {
    display: flex;
    gap: 8px;
    align-items: baseline;
    color: var(--scs-muted);
  }
  .elective-course-table td:nth-child(4),
  .elective-course-table td:nth-child(5) {
    grid-column: 1 / -1;
    color: var(--scs-muted);
  }
  .elective-course-table td:nth-child(4) span {
    display: inline;
    margin-right: 8px;
  }
  .elective-course-table td:nth-child(6) {
    grid-column: 1 / -1;
  }
  .elective-course-desc summary {
    padding-block: 6px;
  }
}
</style>
