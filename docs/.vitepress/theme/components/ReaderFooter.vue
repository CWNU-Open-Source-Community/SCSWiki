<script setup lang="ts">
import { computed } from 'vue';
import { useData, withBase } from 'vitepress';
import { sectionHref } from '../../site-map';
import { readerTopics } from '../reader-nav';
import ReaderIcon from './ReaderIcon.vue';

const props = defineProps<{ path: string; missing?: boolean }>();
const { theme, frontmatter } = useData();
const neighbors = computed(() => {
  const links = readerTopics(theme.value.sidebar, props.path).flatMap((group) => group.links);
  const current = links.findIndex((item) => item.current);
  return current < 0 ? [] : [links[current - 1], links[current + 1]];
});
</script>

<template>
  <footer class="reader-footer">
    <nav v-if="neighbors.length" class="reader-neighbors" aria-label="相邻文章">
      <template v-for="(item, i) in neighbors" :key="i">
        <a v-if="item" :class="{ forward: i }" :href="withBase(item.link)">
          <ReaderIcon v-if="!i" name="prev" />
          <span
            ><small>{{ i ? '下一篇' : '上一篇' }}</small
            >{{ item.text }}</span
          >
          <ReaderIcon v-if="i" name="next" />
        </a>
      </template>
    </nav>
    <div class="reader-colophon">
      <a :href="withBase('/')" class="reader-home"
        ><img :src="withBase('/logo.svg')" width="24" height="24" alt="" />SCSWiki</a
      >
      <nav aria-label="站点信息">
        <template v-if="!missing && !frontmatter.scsApp">
          <a
            :href="
              withBase(
                '/contribute/revise?path=/' +
                  path.replace(/\.md$/, '').replace(/(^|\/)index$/, '$1'),
              )
            "
            >改进本页</a
          >
          <a
            :href="'https://github.com/CWNU-Open-Source-Community/SCSWiki/edit/main/docs/' + path"
            target="_blank"
            rel="noopener noreferrer"
            >编辑此页<ReaderIcon name="external"
          /></a>
        </template>
        <a :href="withBase('/faq/content-correction')">内容纠错</a>
        <a :href="withBase('/about/contribute')">参与贡献</a>
        <a :href="withBase(sectionHref('about'))">关于本站</a>
      </nav>
    </div>
    <small>{{ theme.footer?.copyright }}</small>
  </footer>
</template>
