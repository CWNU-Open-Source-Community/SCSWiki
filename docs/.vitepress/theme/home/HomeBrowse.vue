<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';
import { type SiteSection } from '../../site-map';
import { courses } from './catalog';
import HomeRow from './HomeRow.vue';
import SelectionMarker from './SelectionMarker.vue';

const props = defineProps<{ section: SiteSection; courseId?: string }>();
const course = computed(() =>
  props.section.id === 'courses' ? courses.find((item) => item.id === props.courseId) : undefined,
);
const isCourses = computed(() => props.section.id === 'courses' && !course.value);
const current = ref(0);
const links = computed(() => (isCourses.value ? courses : props.section.links));
const group = computed(() => course.value?.groups[current.value]);
const repository = 'https://github.com/CWNU-Open-Source-Community/SCSWiki';
const community = [
  { href: repository + '/graphs/contributors', title: '贡献者列表' },
  { href: 'https://qm.qq.com/q/GKen4KYYaC', title: '加入交流群' },
];
type Contributor = { avatar_url: string; html_url: string; login: string };
const contributors = ref<Contributor[]>([]);
onMounted(async () => {
  if (props.section.id !== 'about') return;
  try {
    const response = await fetch(withBase('/contributors.json'));
    if (!response.ok) return;
    const list: Contributor[] = await response.json();
    contributors.value = list
      .filter((item) => item.login && item.avatar_url && item.html_url)
      .slice(0, 8);
  } catch (error) {
    console.warn('贡献者头像加载失败', error);
  }
});
</script>
<template>
  <section
    class="air-wrap air-browse"
    aria-labelledby="air-heading"
    :data-list="course ? 'files' : isCourses ? 'courses' : 'guide'"
  >
    <div class="air-path">
      <a class="air-return" :href="course ? '#courses' : withBase('/')">
        <svg class="line" aria-hidden="true"><use href="#air-back" /></svg>
        {{ course ? '课程资料' : '首页' }}
      </a>
    </div>
    <div class="air-heading-line">
      <h1 id="air-heading">{{ course?.title ?? section.title }}</h1>
      <a v-if="isCourses" class="air-external air-extra" :href="withBase('/materials/')">
        全部课程<svg class="line" aria-hidden="true"><use href="#air-out" /></svg>
      </a>
    </div>
    <template v-if="course">
      <div v-if="course.groups.length > 1" class="air-groups" role="group" aria-label="资料类型">
        <SelectionMarker :selected="group?.title" />
        <button
          v-for="(item, i) in course.groups"
          :key="item.title"
          type="button"
          :aria-pressed="current === i"
          @click="current = i"
        >
          {{ item.title }}
        </button>
      </div>
      <div class="air-list" aria-live="polite" :key="group?.title">
        <HomeRow v-for="file in group?.files" :key="file.href" :entry="file" />
      </div>
      <div class="air-file-links">
        <a class="air-external" :href="withBase(course.overview)"
          >课程资料详情<svg class="line" aria-hidden="true"><use href="#air-out" /></svg
        ></a>
        <a v-if="course.textbook" class="air-external" :href="withBase(course.textbook)"
          >教材信息<svg class="line" aria-hidden="true"><use href="#air-out" /></svg
        ></a>
      </div>
    </template>
    <template v-else>
      <div class="air-list">
        <HomeRow v-for="item in links" :key="item.href" :entry="item" />
      </div>
      <div v-if="isCourses" class="air-more">
        <HomeRow
          v-for="item in section.links.filter((link) => link.href !== '/materials/')"
          :key="item.href"
          :entry="item"
        />
      </div>
      <div v-else-if="section.id === 'about'" class="air-more">
        <HomeRow v-for="item in community" :key="item.href" :entry="item" />
        <div v-if="contributors.length" class="air-avatars">
          <a v-for="person in contributors" :key="person.login" :href="person.html_url">
            <img
              :src="person.avatar_url"
              :alt="person.login"
              width="30"
              height="30"
              loading="lazy"
            />
          </a>
        </div>
      </div>
    </template>
  </section>
</template>
