<script setup lang="ts">
import { withBase } from 'vitepress';
import { courses } from './catalog';
import { coverStyle } from './covers';
import CoverArt from './CoverArt.vue';
import ReaderIcon from '../components/ReaderIcon.vue';
</script>
<template>
  <nav class="material-index" aria-label="课程资料">
    <a v-for="course in courses" :key="course.id" :href="withBase(course.overview)">
      <span class="index-icon" :style="coverStyle(course.id)"
        ><CoverArt :course="course.id"
      /></span>
      <span
        >{{ course.title }}<small>{{ course.note }}</small></span
      >
      <span class="index-count"
        >{{ course.groups.reduce((count, group) => count + group.files.length, 0) }} 份</span
      >
      <ReaderIcon name="next" />
    </a>
  </nav>
</template>
<style scoped>
.material-index {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 365px), 1fr));
  column-gap: 44px;
}
.material-index a {
  display: flex;
  align-items: center;
  padding: 15px 0;
  gap: 14px;
  border-bottom: 1px solid var(--vp-c-divider);
  color: var(--vp-c-text-1);
  font-weight: 580;
  line-height: 1.4;
  text-decoration: none;
}
.material-index a:hover {
  color: var(--vp-c-brand-1);
}
.index-icon {
  display: block;
  flex: none;
  width: 48px;
  height: 48px;
  background: var(--cover);
  color: var(--drawing);
  border-radius: 12px;
  overflow: hidden;
}
.index-icon svg {
  width: 100%;
  height: 100%;
  stroke-width: 1.5;
}
.index-count,
small {
  font-size: 13px;
  font-weight: 400;
  color: var(--vp-c-text-2);
}
.index-count {
  margin-left: auto;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
small {
  display: block;
  margin-top: 5px;
}
.material-index a > svg {
  flex: none;
  color: var(--vp-c-text-2);
}
@media (max-width: 480px) {
  .material-index a {
    gap: 9px;
    font-size: 15px;
  }
  .index-icon {
    width: 40px;
    height: 40px;
  }
  .index-count,
  small {
    font-size: 12px;
  }
}
</style>
