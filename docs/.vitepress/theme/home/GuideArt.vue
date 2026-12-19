<script setup lang="ts">
import { withBase } from 'vitepress';

defineProps<{ section: string }>();
</script>

<template>
  <img
    class="guide-art"
    :src="withBase('/images/sections/' + section + '.webp')"
    width="1120"
    height="848"
    alt=""
    draggable="false"
  />
</template>
