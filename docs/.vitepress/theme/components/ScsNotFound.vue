<script lang="ts">
import { courseMaterials, type CourseMaterials } from '../../materials';

export type MovedMaterialFile = {
  title: string;
  href: string;
  format: string;
  size?: number;
};

export function findMovedMaterialFile(
  pathname: string,
  base = '/',
  materials: Record<string, CourseMaterials> = courseMaterials,
): MovedMaterialFile | null {
  const withoutQueryOrHash = pathname.split(/[?#]/, 1)[0] ?? '';
  if (!withoutQueryOrHash) return null;

  let decoded = withoutQueryOrHash;
  try {
    decoded = decodeURIComponent(withoutQueryOrHash);
  } catch {
    decoded = withoutQueryOrHash;
  }

  const trimmedBase = (base ?? '/').replace(/^\/+|\/+$/g, '');
  const cleanBase = trimmedBase ? `/${trimmedBase}` : '/';
  let cleanPath = decoded.startsWith('/') ? decoded : `/${decoded}`;

  if (cleanBase !== '/') {
    if (cleanPath === cleanBase) {
      cleanPath = '/';
    } else if (cleanPath.startsWith(`${cleanBase}/`)) {
      cleanPath = cleanPath.slice(cleanBase.length);
    } else {
      return null;
    }
  }

  for (const course of Object.values(materials)) {
    for (const category of course.categories) {
      for (const resource of category.resources) {
        for (const file of resource.files) {
          if (file.legacyHrefs?.includes(cleanPath)) {
            return {
              title: file.title,
              href: file.href,
              format: file.format,
              size: file.size,
            };
          }
        }
      }
    }
  }

  return null;
}
</script>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useData, withBase } from 'vitepress';

const { site } = useData();
const moved = ref<MovedMaterialFile | null>(null);

function formatFileSize(bytes?: number) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
  }
  return `${(kb / 1024).toFixed(1)} MB`;
}

const movedSizeLabel = computed(() => {
  if (!moved.value) return '';
  return formatFileSize(moved.value.size) || moved.value.format;
});

onMounted(() => {
  moved.value = findMovedMaterialFile(window.location.pathname, site.value.base);
});

const links = [
  { text: '新生报到指南', description: '报到准备、缴费资助与新生问答', link: '/start/' },
  { text: '课程学习资料', description: '课程笔记、实验参考与复习资料', link: '/materials/' },
  { text: '活动与竞赛中心', description: '开源活动、学科竞赛与实践入口', link: '/events/' },
  {
    text: '反馈错误或过期内容',
    description: '告诉我们哪个链接失效了',
    link: '/faq/content-correction',
  },
  { text: '如何贡献', description: '了解如何补充和维护站内资料', link: '/about/contribute' },
];

function openSearch() {
  const button = document.querySelector<HTMLElement>('.site-chrome .air-find');
  button?.click();
}
</script>

<template>
  <main class="scs-not-found">
    <div class="scs-not-found__inner">
      <section v-if="moved" class="scs-not-found__moved" role="status" aria-label="文件迁移提示">
        <p class="scs-not-found__moved-text">
          文件已迁移：<strong>{{ moved.title }}</strong
          ><template v-if="movedSizeLabel">（{{ movedSizeLabel }}）</template>
        </p>
        <a class="scs-button primary" :href="withBase(moved.href)">下载文件</a>
      </section>
      <p class="scs-not-found__code" aria-hidden="true">404</p>
      <h1 class="scs-not-found__title">页面不存在</h1>
      <p class="scs-not-found__lead">
        你访问的页面暂时不存在，可能是链接拼写错误、页面已调整位置，或仍在整理中。
      </p>
      <div class="scs-not-found__actions">
        <a class="scs-button primary" :href="withBase('/')">返回首页</a>
        <button class="scs-button secondary" type="button" @click="openSearch">搜索文档</button>
      </div>
      <nav class="scs-not-found__links" aria-label="常用入口">
        <a v-for="item in links" :key="item.link" :href="withBase(item.link)">
          <strong>{{ item.text }}</strong>
          <span>{{ item.description }}</span>
        </a>
      </nav>
    </div>
  </main>
</template>

<style scoped>
.scs-not-found__moved {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px 20px;
  margin-bottom: 28px;
  padding: 16px 20px;
  border: 1px solid var(--inside-line);
  border-left: 3px solid var(--inside-accent);
  border-radius: 10px;
  background: var(--inside-soft);
  color: var(--inside-ink);
}
.scs-not-found__moved-text {
  margin: 0;
  font-size: 15px;
  line-height: 1.65;
}
.scs-not-found__moved .scs-button {
  min-height: 44px;
  text-decoration: none;
}
</style>
