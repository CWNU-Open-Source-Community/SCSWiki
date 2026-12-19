<script setup lang="ts">
import type { CourseId } from './catalog';
import CoverArt from './CoverArt.vue';
import { coverStyle } from './covers';

defineProps<{ course: CourseId }>();
</script>

<template>
  <div class="course-badge" :style="coverStyle(course)"><CoverArt :course="course" /></div>
</template>

<style scoped>
.course-badge {
  position: relative;
  overflow: hidden;
  border-radius: 5px 12px 12px 5px;
  width: 68px;
  height: 76px;
  padding: 3px 0 4px 4px;
  flex-shrink: 0;
  background: linear-gradient(125deg, #ffffff15, #0c0c1805), var(--cover);
  box-shadow:
    0 4px 8px #14142a17,
    inset 3px 0 3px #14224718;
}
.course-badge::before {
  content: '';
  position: absolute;
  inset: 0 auto 0 5px;
  width: 1px;
  background: #11163321;
  box-shadow: 1px 0 #ffffff35;
}
.course-badge :deep(svg) {
  height: 100%;
  width: 100%;
  color: var(--drawing);
  stroke-width: 1.3;
}

@media (max-width: 680px) {
  .course-badge {
    width: 52px;
    height: 60px;
    border-radius: 4px 10px 10px 4px;
  }
}
</style>
