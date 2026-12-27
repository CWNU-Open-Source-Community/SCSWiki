<script setup lang="ts">
import { withBase } from 'vitepress';
import ReaderIcon from '../components/ReaderIcon.vue';
import { contributorsUrl, useContributors } from './contributors';

defineProps<{ compact?: boolean }>();
const { people: contributors, isLedger } = useContributors();
</script>

<template>
  <section
    v-if="!compact || contributors.length"
    class="air-credits"
    :class="{ 'guide-credits': compact }"
    aria-label="贡献者"
  >
    <div :class="{ 'air-wrap': !compact }">
      <h2>
        <a v-if="isLedger" :href="withBase('/leaderboard/')" aria-label="查看共建贡献榜"
          >贡献榜<ReaderIcon name="next"
        /></a>
        <a
          v-else
          :href="contributorsUrl"
          aria-label="在 GitHub 查看所有贡献者"
          target="_blank"
          rel="noopener noreferrer"
          >贡献者<ReaderIcon name="open"
        /></a>
      </h2>
      <ul v-if="contributors.length" class="air-roster">
        <li v-for="person in contributors" :key="person.key">
          <a
            :href="person.href"
            :target="person.external ? '_blank' : undefined"
            :rel="person.external ? 'noopener noreferrer' : undefined"
          >
            <span class="air-portrait" aria-hidden="true">
              {{ person.name.charAt(0).toUpperCase() }}
              <img
                v-if="person.avatarUrl"
                :src="person.avatarUrl"
                width="44"
                height="44"
                alt=""
                loading="lazy"
                referrerpolicy="no-referrer"
                @error="($event.target as HTMLImageElement).hidden = true"
              />
            </span>
            <span>{{ person.name }}</span>
          </a>
        </li>
      </ul>
      <a v-if="!compact" class="air-join" :href="withBase('/contribute/')"
        >参与贡献<ReaderIcon name="next"
      /></a>
    </div>
  </section>
</template>

<style scoped>
#scs-air .air-credits {
  background: var(--pale);
}
#scs-air .air-credits .air-wrap {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  column-gap: clamp(16px, 4cqw, 64px);
  padding-block: clamp(22px, 2.4cqw, 34px);
  border-top: 1px solid var(--rule);
}
#scs-air .air-credits h2 {
  font-size: clamp(16px, 1.5cqw, 19px);
  font-weight: 600;
}
#scs-air .air-credits a {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 44px;
  border-radius: 8px;
  transition: color 0.2s;
}
#scs-air .air-credits svg {
  width: 15px;
  height: 15px;
  stroke-width: 2;
}
#scs-air .air-credits .air-join {
  grid-column: 3;
  color: var(--link);
  font-size: 15px;
  font-weight: 500;
  gap: 2px;
}
#scs-air .air-roster {
  padding: 0;
  list-style: none;
}
#scs-air .air-roster {
  container: roster / inline-size;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  row-gap: 18px;
  margin: 0;
}
#scs-air .air-roster li {
  container-type: inline-size;
  flex: 1;
  min-width: 0;
}
#scs-air .air-roster a {
  flex-direction: column;
  padding-inline: 4px;
  gap: 8px;
  text-align: center;
  overflow-wrap: anywhere;
  color: var(--deep);
  font-size: clamp(13px, 12cqw, 15px);
  font-weight: 510;
}
#scs-air .air-portrait {
  position: relative;
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: linear-gradient(145deg, #fcfdff 3%, #ced4e0 94%);
  box-shadow: var(--rim);
  color: var(--deep);
  font-weight: 620;
  font-size: 19px;
  line-height: 1;
}
#scs-air .air-portrait img {
  position: absolute;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  object-fit: cover;
}
#scs-air .guide-credits {
  margin-top: clamp(22px, 2.35cqw, 34px);
  background: none;
}
#scs-air .guide-credits h2 {
  display: flex;
  font-size: clamp(20px, 1.65cqw, 24px);
  font-weight: 625;
  margin-bottom: 10px;
}
#scs-air .guide-credits .air-roster {
  background: var(--inside-paper);
  border-radius: var(--radius);
  box-shadow: var(--edge);
  padding: 24px 12px;
}
#scs-air .guide-credits .air-roster a {
  color: var(--inside-deep);
}
#scs-air .air-credits a:is(:focus-visible, :hover, :active) {
  color: var(--link);
}
#scs-air .air-credits .air-join:hover {
  text-decoration: underline;
}
@media (prefers-reduced-motion: no-preference) {
  .air-portrait {
    transition: scale 0.35s var(--spring);
  }
  a:is(:hover, :focus-visible) .air-portrait {
    scale: 1.07;
  }
  a:active .air-portrait {
    scale: 0.95;
    transition-duration: 80ms;
  }
}
@container (max-width: 880px) {
  #scs-air .air-credits .air-wrap {
    padding-block: 10px 24px;
    row-gap: 12px;
  }
  #scs-air .air-credits .air-join {
    grid-row: 1;
  }
  #scs-air .air-roster {
    grid-column: 1 / -1;
  }
}
@container roster (540px <= width < 864px) {
  #scs-air .air-roster:has(li:nth-child(6)) li {
    flex: 0 0 25%;
  }
}
@container roster (width < 540px) {
  #scs-air .air-roster li {
    flex: 0 0 33.33%;
  }
}
@container roster (width < 324px) {
  #scs-air .air-roster li {
    flex-basis: 50%;
  }
}
</style>
