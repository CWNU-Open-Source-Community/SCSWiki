<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

const items = [
  { id: 'overview', label: '总览' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'python', label: 'Python' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'java', label: 'Java' },
  { id: 'csharp', label: 'C#' },
  { id: 'php', label: 'PHP' },
  { id: 'bash', label: 'Shell / Bash' },
  { id: 'cpp', label: 'C++' },
  { id: 'go', label: 'Go' },
  { id: 'c', label: 'C' },
  { id: 'rust', label: 'Rust' },
  { id: 'kotlin', label: 'Kotlin' },
  { id: 'ruby', label: 'Ruby' },
  { id: 'swift', label: 'Swift' },
  { id: 'dart', label: 'Dart' },
  { id: '参考资料', label: '参考资料' },
  { id: '阅读说明', label: '阅读说明' },
];

const activeId = ref('overview');
let framePending = false;

function updateActiveItem() {
  framePending = false;
  const activationLine = Math.max(120, window.innerHeight * 0.2);
  let current = items[0].id;

  for (const item of items) {
    const section = document.getElementById(item.id);
    if (section && section.getBoundingClientRect().top <= activationLine) {
      current = item.id;
    }
  }

  activeId.value = current;
}

function handleScroll() {
  if (framePending) return;
  framePending = true;
  window.requestAnimationFrame(updateActiveItem);
}

onMounted(() => {
  window.addEventListener('scroll', handleScroll, { passive: true });
  updateActiveItem();
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', handleScroll);
});
</script>

<template>
  <!-- VitePress provides the same heading links in its mobile outline. -->
  <nav class="programming-language-nav" aria-label="程序设计语言目录">
    <span class="programming-language-nav__title">程序设计语言</span>
    <a
      v-for="item in items"
      :key="item.id"
      class="programming-language-nav__link"
      :class="{ 'is-active': activeId === item.id }"
      :aria-current="activeId === item.id ? 'location' : undefined"
      :href="`#${item.id}`"
    >
      {{ item.label }}
    </a>
  </nav>
</template>
