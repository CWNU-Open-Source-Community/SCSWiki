<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import { filterCourses } from './catalog';
import { coverStyle } from './covers';
import CoverArt from './CoverArt.vue';
import './library.css';
import ReaderIcon from '../components/ReaderIcon.vue';

const query = ref('');
const search = ref<HTMLInputElement>();
const results = computed(() => filterCourses(query.value, ''));
</script>
<template>
  <section class="material-index" aria-label="课程资料">
    <div class="index-tools">
      <label class="library-filter">
        <ReaderIcon name="search" />
        <input
          ref="search"
          v-model="query"
          type="search"
          placeholder="搜索课程或简称"
          aria-label="搜索课程或简称"
          autocomplete="off"
          @keydown.esc.stop="query = ''"
        />
      </label>
      <a :href="withBase('/study/')"><ReaderIcon name="book" />专业学习</a>
    </div>
    <nav v-if="results.length" aria-label="按课程查看资料">
      <a v-for="course in results" :key="course.id" :href="withBase(course.overview)">
        <span class="index-icon" :style="coverStyle(course.id)">
          <CoverArt :course="course.id" />
        </span>
        <span class="index-name"
          >{{ course.title }}<small>{{ course.note }}</small></span
        >
        <span class="index-count"
          >{{ course.groups.reduce((count, group) => count + group.files.length, 0) }} 份</span
        >
        <ReaderIcon name="next" />
      </a>
    </nav>
    <p v-else role="status">
      没有匹配的课程。<button
        type="button"
        @click="
          query = '';
          search?.focus();
        "
      >
        查看全部课程
      </button>
    </p>
  </section>
</template>
<style scoped>
.material-index {
  container: index / inline-size;
  scroll-margin-block-start: calc(var(--vp-nav-height) + 56px);
}
.material-index nav {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 368px), 1fr));
  column-gap: clamp(25px, 3.2cqi, 44px);
}
.material-index a,
.index-tools {
  display: flex;
  align-items: center;
}
.material-index a {
  text-decoration: none;
  line-height: 1.4;
}
.index-tools {
  gap: 14px;
  justify-content: space-between;
  margin: 18px 0 10px;
}
.index-tools .library-filter {
  max-width: 330px;
}
.index-tools a,
.material-index p button {
  flex: none;
  min-height: 44px;
  gap: 7px;
  font-size: 15px;
  color: var(--inside-accent);
}
.index-tools a:hover,
.material-index p button:hover {
  text-decoration: underline;
}
.material-index nav a {
  gap: 12px;
  padding: 15px 0;
  border-bottom: 1px solid var(--inside-line);
  color: var(--inside-ink);
}
.index-name {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-wrap: balance;
}
.index-icon {
  display: block;
  flex: none;
  width: 48px;
  height: 54px;
  padding: 3px 0 3px 3px;
  background:
    linear-gradient(90deg, transparent 5%, #18243b1a 8%, #ffffff2a 10%, transparent 14%),
    var(--cover);
  color: var(--drawing);
  border-radius: 3px 9px 9px 3px;
  box-shadow:
    0 3px 6px #15223e15,
    inset 1px 0 2px #1b244011;
  overflow: hidden;
}
.index-icon svg {
  width: 100%;
  height: 100%;
  stroke-width: 1.6;
}
.index-count,
small {
  font-size: 13px;
  font-weight: 400;
  color: var(--inside-muted);
}
.index-count {
  margin-left: auto;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
small {
  display: block;
  margin-top: 4px;
}
.material-index svg {
  flex: none;
}
.material-index nav a > svg {
  width: 17px;
  color: var(--inside-muted);
}
.material-index nav a:hover,
.material-index nav a:hover > svg {
  color: var(--inside-accent);
}
@container index (max-width: 410px) {
  .material-index nav a {
    gap: 8px;
    padding-block: 12px;
  }
  .index-icon {
    width: 40px;
    height: 46px;
  }
  .index-name {
    font-size: 16px;
  }
  .index-count,
  small {
    font-size: 12px;
  }
  .index-tools a {
    font-size: 14px;
  }
  .index-tools {
    gap: 10px;
  }
  .library-filter {
    gap: 6px;
    padding-inline: 10px;
  }
}
@container index (max-width: 315px) {
  .index-tools a svg {
    display: none;
  }
}
</style>
