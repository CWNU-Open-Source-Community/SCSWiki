<script setup lang="ts">
import { ref } from 'vue';
import { useData, withBase } from 'vitepress';
import ReaderIcon from '../components/ReaderIcon.vue';
import SelectionMarker from './SelectionMarker.vue';
import { currentTerm, type Timetables } from './guide-data';
import GuideIcon from './GuideIcon.vue';

defineProps<{ href: string; title: string }>();
const { frontmatter } = useData();
const tables: Timetables = frontmatter.value.timetables;
const selected = ref(currentTerm(tables, new Date()));
const icons = ['sunrise', 'sun', 'moon'];
</script>

<template>
  <section class="guide-preview guide-schedule" aria-labelledby="timetable-heading">
    <div class="guide-clock">
      <h2 id="timetable-heading">
        <a :href="withBase(href)">{{ title }} <ReaderIcon name="next" /></a>
      </h2>
      <div role="group" aria-label="作息季节" class="guide-seasons">
        <SelectionMarker :selected="selected.season" />
        <button
          v-for="table in tables"
          :key="table.season"
          type="button"
          :aria-pressed="selected.season === table.season"
          @click="selected = table"
        >
          {{ table.season }}
        </button>
      </div>
    </div>
    <div class="guide-times" aria-live="polite" aria-atomic="true">
      <div v-for="(row, index) in selected.periods" :key="row.label" class="guide-period">
        <GuideIcon :icon="icons[index]" />
        <strong>{{ row.label }}</strong>
        <span>第 {{ row.first }}–{{ row.last }} 节</span>
        <span class="guide-hours">{{ row.start }} <i>–</i> {{ row.end }}</span>
      </div>
      <div class="guide-date">
        <span>{{ selected.dates }}</span>
        <a :href="withBase(href + '#' + selected.season + '作息')"
          >完整时间表<ReaderIcon name="open"
        /></a>
      </div>
    </div>
  </section>
</template>
