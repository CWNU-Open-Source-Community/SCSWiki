<script setup lang="ts">
import HomeIcons from '../home/HomeIcons.vue';
import SiteHeader from './SiteHeader.vue';
import '../home/header.css';

defineProps<{ active?: string }>();
const searchOpen = defineModel<boolean>('searchOpen', { required: true });
</script>

<template>
  <div id="scs-air" class="site-chrome" :class="{ 'is-searching': searchOpen }">
    <HomeIcons />
    <div class="air-page" :class="{ 'air-inside': !searchOpen }">
      <SiteHeader :active="active" v-model:search-open="searchOpen" />
    </div>
  </div>
</template>
