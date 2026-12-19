<script setup lang="ts">
import { withBase } from 'vitepress';
import { sectionHref } from '../../site-map';

defineProps<{ section: string }>();
</script>

<template>
  <footer class="section-footer">
    <div class="air-wrap">
      <a :href="withBase('/')" aria-label="SCSWiki 首页">
        <img :src="withBase('/logo.svg')" alt="" width="24" height="24" />SCSWiki
      </a>
      <nav aria-label="站点信息">
        <a :href="withBase('/faq/content-correction')">内容纠错</a>
        <a :href="withBase('/about/contribute')">参与贡献</a>
        <a v-if="section !== 'about'" :href="withBase(sectionHref('about'))">关于本站</a>
        <a v-else :href="withBase('/about/')">项目介绍</a>
      </nav>
    </div>
  </footer>
</template>
