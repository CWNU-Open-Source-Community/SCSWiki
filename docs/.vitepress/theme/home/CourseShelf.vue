<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';
import { filterCourses } from './catalog';
import { covers, coverStyle } from './covers';
import CoverArt from './CoverArt.vue';
import SelectionMarker from './SelectionMarker.vue';

const selected = defineModel<string>('group', { required: true });
const query = defineModel<string>('query', { required: true });
const choices = ['', '知识点笔记', '实验资料', '试题资料'];
const results = computed(() => filterCourses(query.value, selected.value));
const search = ref<HTMLInputElement>();
</script>
<template>
  <div class="shelf-tools">
    <div class="air-groups" role="group" aria-label="按资料类型筛选课程">
      <SelectionMarker :selected="selected" />
      <button
        v-for="item in choices"
        :key="item"
        type="button"
        :aria-pressed="selected === item"
        @click="selected = item"
      >
        {{ item || '全部课程' }}
      </button>
    </div>
    <label class="shelf-filter">
      <svg class="line" aria-hidden="true"><use href="#air-search" /></svg>
      <input
        ref="search"
        type="search"
        v-model="query"
        autocomplete="off"
        placeholder="搜索课程或简称"
        aria-label="搜索课程或简称"
        @keydown.esc.stop="query = ''"
      />
    </label>
  </div>
  <p v-if="!results.length" class="shelf-empty" role="status">
    没有匹配的课程。<button
      type="button"
      @click="
        query = '';
        selected = '';
        search?.focus();
      "
    >
      查看全部课程
    </button>
  </p>
  <div class="course-shelf" aria-label="课程目录">
    <a
      v-for="course in results"
      :key="course.id"
      :href="withBase(course.href)"
      class="shelf-book"
      :style="coverStyle(course.id)"
    >
      <span class="book-face" :class="{ 'long-name': course.title.length > 10 }">
        <CoverArt :course="course.id" />
        <span class="book-name">{{ course.title }}</span>
        <span class="book-en" lang="en">{{ covers[course.id][0] }}</span>
        <span class="book-count">
          <span v-if="!course.groups.length">暂无资料</span>
          <span
            v-for="item in course.groups.filter((g) => !selected || g.title === selected)"
            :key="item.title"
            >{{ item.files.length }} 份{{
              item.title.replace('知识点', '').replace('资料', '')
            }}</span
          >
        </span>
      </span>
    </a>
  </div>
</template>
