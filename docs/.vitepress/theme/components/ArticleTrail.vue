<script setup lang="ts">
import { withBase } from 'vitepress';
import { computed } from 'vue';
import { articleFiles, articleGroups } from '../article';
import GuideArt from '../home/GuideArt.vue';
import ReaderIcon from './ReaderIcon.vue';

const props = defineProps<{ path: string; section?: string }>();
const groups = computed(() => articleGroups(props.path, Boolean(props.section)));
const files = computed(() => articleFiles(props.path));
</script>

<template>
  <nav v-if="files.length" class="article-trail" aria-label="资料下载">
    <h2>资料下载</h2>
    <div class="article-trail-files">
      <a v-for="file in files" :key="file.href" :href="withBase(file.href)" download>
        <ReaderIcon :name="file.format === 'PDF' ? 'file' : 'archive'" />
        <span>{{ file.title }}</span>
        <small>{{ file.format }}</small>
        <ReaderIcon name="download" />
      </a>
    </div>
  </nav>
  <section
    v-if="!section && (path === 'faq/index.md' || path === 'faq/content-correction.md')"
    class="article-trail article-feedback"
  >
    <h2>如何反馈错误或过期内容？</h2>
    <ol>
      <li>复制出问题的页面链接，说明哪句话有误或哪些内容已过期。</li>
      <li>如果有更新的公开资料，附上来源名称、链接和适用时间。</li>
      <li>删去个人信息和内部系统链接，再选择对应的 GitHub 表单或通过社区交流群反馈。</li>
    </ol>
    <div class="article-trail-links">
      <a
        :href="
          withBase(
            '/contribute/fix?path=/' + path.replace(/\.md$/, '').replace(/(^|\/)index$/, '$1'),
          )
        "
        >站内快速纠错<ReaderIcon name="next"
      /></a>
      <a
        href="https://github.com/CWNU-Open-Source-Community/SCSWiki/issues/new?template=content-error.yml"
        target="_blank"
        rel="noopener noreferrer"
        >反馈内容错误<ReaderIcon name="external"
      /></a>
      <a
        href="https://github.com/CWNU-Open-Source-Community/SCSWiki/issues/new?template=outdated-content.yml"
        target="_blank"
        rel="noopener noreferrer"
        >反馈过期内容<ReaderIcon name="external"
      /></a>
      <a href="https://qm.qq.com/q/GKen4KYYaC" target="_blank" rel="noopener noreferrer"
        >加入交流群反馈（无需 GitHub）<ReaderIcon name="external"
      /></a>
    </div>
  </section>
  <nav v-for="group in groups" :key="group.title" class="article-trail" :aria-label="group.title">
    <h2>{{ group.title }}</h2>
    <div class="article-trail-links">
      <a v-for="link in group.links" :key="link.href" :href="withBase(link.href)">
        <span>
          <strong>{{ link.title }}</strong>
          <small v-if="link.note">{{ link.note }}</small>
        </span>
        <ReaderIcon name="next" />
      </a>
    </div>
  </nav>
  <a
    v-if="!section && path === 'campus/index.md'"
    class="article-map-link"
    :href="withBase('/start/xingshu-campus-map')"
  >
    <GuideArt section="xingshu" />
    <span><strong>行署校区三维地图</strong><small>切换视角，按建筑名称定位</small></span>
    <ReaderIcon name="next" />
  </a>
</template>
