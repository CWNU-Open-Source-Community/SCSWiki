<script setup lang="ts">
import { computed } from 'vue';
import { useData } from 'vitepress';
import ReaderIcon from './ReaderIcon.vue';

type Source = {
  name: string;
  url: string;
};

const { frontmatter, page } = useData();

const contentTypeLabels: Record<string, string> = {
  'official-source': '据官方资料整理',
  verified: '维护者核验',
  experience: '学生经验',
  archived: '历史归档',
};

const statusLabels: Record<string, string> = {
  draft: '草稿',
  active: '有效',
  'needs-review': '待核验',
  archived: '已归档',
};

const contentType = computed(() => String(frontmatter.value.content_type ?? ''));
const status = computed(() => String(frontmatter.value.status ?? ''));
const sources = computed<Source[]>(() => {
  const value = frontmatter.value.sources;
  return Array.isArray(value) ? value : [];
});

const lastUpdated = computed(() => page.value.lastUpdated || frontmatter.value.last_verified);

const formatDateTime = (value: unknown) => {
  if (!value) {
    return '暂无记录';
  }

  const date = value instanceof Date ? value : new Date(Number(value) || String(value));

  if (!Number.isNaN(date.getTime())) {
    return date.toLocaleDateString('zh-CN', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  }

  const text = String(value);
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : text;
};

const maintainers = computed(() => {
  const value = frontmatter.value.maintainers;
  return Array.isArray(value) ? value.join('、') : '未填写';
});

const audience = computed(() => {
  const value = frontmatter.value.audience;
  return Array.isArray(value) && value.length > 0 ? value.join('、') : '所有读者';
});
</script>

<template>
  <details class="content-meta" aria-label="资料来源与更新信息">
    <summary>
      <span>{{ contentTypeLabels[contentType] ?? contentType }}</span>
      <span v-if="status !== 'active'" class="content-meta__notice">
        {{ statusLabels[status] ?? status }}
      </span>
      <span v-if="sources.length">{{ sources.length }} 个来源</span>
      <span v-else>无公开来源</span>
      <ReaderIcon name="next" />
    </summary>
    <div class="content-meta__body">
      <dl>
        <div>
          <dt>适用对象</dt>
          <dd>{{ audience }}</dd>
        </div>
        <div>
          <dt>维护者</dt>
          <dd>{{ maintainers }}</dd>
        </div>
        <div>
          <dt>更新于</dt>
          <dd>{{ formatDateTime(lastUpdated) }}</dd>
        </div>
        <div>
          <dt>内容状态</dt>
          <dd>{{ statusLabels[status] ?? status }}</dd>
        </div>
      </dl>
      <div v-if="sources.length" class="content-meta__sources">
        <a
          v-for="source in sources"
          :key="source.url"
          class="content-meta__source"
          :href="source.url"
          target="_blank"
          rel="noreferrer"
        >
          {{ source.name }}<ReaderIcon name="open" />
        </a>
      </div>
    </div>
  </details>
</template>
