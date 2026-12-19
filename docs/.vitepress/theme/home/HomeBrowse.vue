<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { sectionHref, type SiteSection } from '../../site-map';
import { courses } from './catalog';
import { covers } from './covers';
import CourseBadge from './CourseBadge.vue';
import CourseShelf from './CourseShelf.vue';
import SectionGuide from './SectionGuide.vue';
import MaterialResourceList from '../components/MaterialResourceList.vue';
import ReaderIcon from '../components/ReaderIcon.vue';
import './browse.css';

const props = defineProps<{ section: SiteSection; courseId?: string }>();
const course = computed(() =>
  props.section.id === 'courses' ? courses.find((item) => item.id === props.courseId) : undefined,
);
const selected = ref('');
const query = ref('');
const browse = ref<HTMLElement>();

// Return to the book the reader just closed, even far down the mobile shelf.
watch(
  course,
  (next, previous) => {
    if (!previous || next) return;
    const book = browse.value?.querySelector<HTMLElement>(
      '.shelf-book[href="' + withBase(previous.href) + '"]',
    );
    book?.focus({ preventScroll: true });
    // VitePress resets the scroll position at the end of a route change.
    if (book)
      requestAnimationFrame(() => {
        if (document.activeElement === book)
          book.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      });
  },
  { flush: 'post' },
);
</script>
<template>
  <section
    ref="browse"
    class="air-wrap air-browse"
    aria-labelledby="air-heading"
    :data-section="section.id"
  >
    <nav class="air-path" aria-label="当前位置">
      <a
        :key="course?.id"
        class="air-return"
        :href="withBase(course ? sectionHref('courses') : '/')"
        ><ReaderIcon name="prev" />{{ course ? '课程资料' : '首页' }}</a
      >
      <div v-if="course" class="shelf-related">
        <a v-if="course.textbook" :href="withBase(course.textbook)"
          ><ReaderIcon name="book" />教材信息</a
        >
        <a :href="withBase(course.overview)">课程资料详情<ReaderIcon name="open" /></a>
      </div>
    </nav>

    <template v-if="course">
      <div class="course-heading">
        <CourseBadge :course="course.id" />
        <div>
          <h1 id="air-heading">{{ course.title }}</h1>
          <span lang="en">{{ covers[course.id][0] }}</span>
        </div>
      </div>
      <MaterialResourceList :key="course.id" :course="course.id" :initial-group="selected" />
    </template>

    <template v-else-if="section.id === 'courses'">
      <div class="library-title">
        <h1 id="air-heading">{{ section.title }}</h1>
        <nav aria-label="课程相关页面" class="shelf-related">
          <a v-for="item in section.links" :key="item.href" :href="withBase(item.href)"
            >{{ item.title }}<ReaderIcon name="open"
          /></a>
        </nav>
      </div>
      <CourseShelf v-model:group="selected" v-model:query="query" />
    </template>
    <SectionGuide v-else :section="section" />
  </section>
</template>
