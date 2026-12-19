<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import type { SiteSection } from '../../site-map';
import { courses } from './catalog';
import { contributorsUrl } from './contributors';
import { covers, coverStyle } from './covers';
import CoverArt from './CoverArt.vue';
import CourseShelf from './CourseShelf.vue';
import GuideArt from './GuideArt.vue';
import GuideIcon from './GuideIcon.vue';
import HomeContributors from './HomeContributors.vue';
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
      '.shelf-book[href="' + previous.href + '"]',
    );
    book?.focus({ preventScroll: true });
    book?.scrollIntoView({ block: 'nearest' });
  },
  { flush: 'post' },
);

const community = [
  {
    href: contributorsUrl,
    title: '贡献者列表',
    icon: 'users',
    note: '在 GitHub 查看项目贡献记录',
  },
  {
    href: 'https://qm.qq.com/q/GKen4KYYaC',
    title: '加入交流群',
    icon: 'chat',
    note: '与其他同学交流资料和使用反馈',
  },
];

const featured: Record<string, string[]> = {
  campus: ['/start/', '/start/xingshu-campus-map'],
  services: ['/services/transfer-major', '/services/'],
  research: ['/events/#explore', '/research/platforms'],
  career: ['/career/postgraduate-exam'],
  faculty: ['/teacher/'],
  about: ['/about/', '/about/contribute'],
};
const actions = computed(() =>
  props.section.links.filter((link) => featured[props.section.id]?.includes(link.href)),
);
const remaining = computed(() =>
  props.section.links.filter((link) => !actions.value.includes(link)),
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
      <a :key="course?.id" class="air-return" :href="course ? '#courses' : withBase('/')"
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
      <div class="course-heading" :style="coverStyle(course.id)">
        <div class="course-badge"><CoverArt :course="course.id" /></div>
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
    <template v-else>
      <div class="guide-cover">
        <GuideArt :section="section.id" />
        <div>
          <h1 id="air-heading">{{ section.title }}</h1>
          <nav class="guide-leads" :aria-label="section.title + '常用入口'">
            <a v-for="item in actions" :key="item.href" :href="withBase(item.href)"
              >{{ item.title }}<ReaderIcon name="next"
            /></a>
          </nav>
        </div>
      </div>
      <div
        class="guide-links"
        :class="{ 'guide-three': remaining.length === 3 || remaining.length === 6 }"
      >
        <a v-for="item in remaining" :key="item.href" :href="withBase(item.href)">
          <GuideIcon :icon="item.icon" />
          <span
            >{{ item.title }}<small>{{ item.note }}</small></span
          >
          <ReaderIcon name="next" />
        </a>
      </div>
      <template v-if="section.id === 'about'">
        <div class="guide-links">
          <a
            v-for="item in community"
            :key="item.href"
            :href="item.href"
            target="_blank"
            rel="noopener"
          >
            <GuideIcon :icon="item.icon" /><span
              >{{ item.title }}<small>{{ item.note }}</small></span
            ><ReaderIcon name="open" />
          </a>
        </div>
        <HomeContributors compact />
      </template>
    </template>
  </section>
</template>
