<script setup lang="ts">
import { computed } from 'vue';
import { withBase } from 'vitepress';
import type { SiteSection } from '../../site-map';
import ReaderIcon from '../components/ReaderIcon.vue';
import GuideArt from './GuideArt.vue';
import GuideIcon from './GuideIcon.vue';
import GuidePreview from './GuidePreview.vue';
import HomeContributors from './HomeContributors.vue';
import { guides } from './guide';
import './guide.css';

const props = defineProps<{ section: SiteSection }>();
const guide = computed(() => guides[props.section.id]);
</script>

<template>
  <header class="guide-title">
    <h1 id="air-heading">{{ section.title }}</h1>
    <a :href="withBase(guide.overview.href)"
      >{{ guide.overview.title }}<ReaderIcon name="open"
    /></a>
  </header>

  <div class="guide-stage">
    <a class="guide-lead" :href="withBase(guide.lead.href)">
      <div class="guide-copy">
        <h2>{{ guide.lead.title }}</h2>
        <p>{{ guide.lead.note }}</p>
        <span class="guide-cta">{{ guide.action }}<ReaderIcon name="next" /></span>
      </div>
      <GuideArt :section="section.id" />
    </a>

    <GuidePreview
      v-if="section.id === 'campus'"
      :href="guide.preview.href"
      :title="guide.preview.title"
    />
    <section v-else class="guide-preview" aria-labelledby="preview-heading">
      <h2 id="preview-heading">
        <a :href="withBase(guide.preview.href)"
          >{{ guide.preview.title }}<ReaderIcon name="next"
        /></a>
      </h2>
      <div class="guide-jumps">
        <a v-for="link in guide.preview.links" :key="link.href" :href="withBase(link.href)">
          {{ link.title }}<ReaderIcon name="open" />
        </a>
      </div>
    </section>
  </div>

  <section class="guide-directory" aria-labelledby="guide-directory-title">
    <h2 id="guide-directory-title">{{ guide.heading }}</h2>
    <div class="guide-resources" :class="{ 'has-map': guide.map }">
      <nav :aria-label="guide.heading" class="guide-links">
        <a
          v-for="link in guide.links"
          :key="link.href"
          :href="withBase(link.href)"
          :target="link.href.startsWith('https:') ? '_blank' : undefined"
          :rel="link.href.startsWith('https:') ? 'noopener noreferrer' : undefined"
        >
          <span class="guide-glyph"><GuideIcon :icon="link.icon" /></span>
          <span class="guide-label"
            >{{ link.title }}<small>{{ link.note }}</small></span
          >
          <ReaderIcon :name="link.href.startsWith('https:') ? 'open' : 'next'" />
        </a>
      </nav>
      <a v-if="guide.map" class="guide-map" :href="withBase(guide.map.href)">
        <img :src="withBase('/images/sections/xingshu.webp')" width="1120" height="737" alt="" />
        <span>{{ guide.map.title }}<ReaderIcon name="open" /></span>
      </a>
    </div>
  </section>

  <section v-if="guide.more" class="guide-more" aria-labelledby="guide-more-title">
    <h2 id="guide-more-title">
      <a :href="withBase(guide.more.href)">{{ guide.more.title }}<ReaderIcon name="next" /></a>
    </h2>
    <div>
      <a v-for="link in guide.more.links" :key="link.href" :href="withBase(link.href)">
        {{ link.title }}<ReaderIcon name="open" />
      </a>
    </div>
  </section>
  <HomeContributors v-else-if="section.id === 'about'" compact />
</template>
