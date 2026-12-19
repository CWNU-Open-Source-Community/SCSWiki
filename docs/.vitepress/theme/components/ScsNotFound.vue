<script setup lang="ts">
import { withBase } from 'vitepress';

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
