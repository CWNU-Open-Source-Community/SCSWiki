<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { courseMaterials, type MaterialCategory, type MaterialFile } from '../../materials';
import SelectionMarker from '../home/SelectionMarker.vue';
import ReaderIcon from './ReaderIcon.vue';
import MaterialPreview from './MaterialPreview.vue';

const props = defineProps<{
  course?: keyof typeof courseMaterials;
  categories?: MaterialCategory[];
  initialGroup?: string;
}>();
const groups = computed(() => {
  const source: MaterialCategory[] =
    props.categories ?? (props.course ? courseMaterials[props.course].categories : []);
  return source.filter((item) => item.resources.some((resource) => resource.files.length));
});
const current = ref('');
const selected = ref<MaterialFile>();
const library = ref<HTMLElement>();
const preview = ref<InstanceType<typeof MaterialPreview>>();
const active = computed(
  () => groups.value.find((g) => g.title === current.value) ?? groups.value[0],
);
const supportsPreview = (file: MaterialFile) => /\.pdf$/i.test(file.href);
watch(
  [groups, () => props.initialGroup],
  () => {
    current.value = props.initialGroup ?? '';
  },
  { immediate: true },
);
watch(
  active,
  (group) => {
    selected.value = group?.resources.flatMap((r) => r.files).find(supportsPreview);
  },
  { immediate: true },
);

async function choose(file: MaterialFile, expand = false) {
  selected.value = file;
  await nextTick();
  if (expand) preview.value?.expand();
}
</script>
<template>
  <section class="material-library" ref="library" aria-label="课程文件">
    <div v-if="active" class="material-layout" :class="{ 'has-preview': selected }">
      <div class="material-shelf">
        <div class="resource-tabs" v-if="groups.length > 1" role="group" aria-label="资料类型">
          <SelectionMarker :selected="active.title" />
          <button
            type="button"
            v-for="group in groups"
            :key="group.title"
            :aria-pressed="active === group"
            @click="current = group.title"
          >
            {{ group.title }}
          </button>
        </div>
        <div :key="active.title" class="resource-sections">
          <article v-for="resource in active.resources" :key="resource.title" class="resource-set">
            <header>
              <h3>{{ resource.title }}</h3>
              <span v-if="resource.status">{{ resource.status }}</span>
            </header>
            <p v-if="resource.description && resource.description !== resource.title + '。'">
              {{ resource.description }}
            </p>
            <div class="resource-papers">
              <div
                v-for="file in resource.files"
                :key="file.href"
                class="paper-row"
                :class="{ selected: file.href === selected?.href }"
              >
                <button
                  v-if="supportsPreview(file)"
                  class="paper-main"
                  type="button"
                  :aria-pressed="file.href === selected?.href"
                  @click="choose(file, (library?.clientWidth ?? 0) < 840)"
                >
                  <span class="paper-symbol"><ReaderIcon name="file" /></span>
                  <span class="paper-name"
                    >{{ file.title
                    }}<small
                      >{{ file.format
                      }}<template v-if="file.role && file.role !== '文档'">
                        · {{ file.role }}</template
                      ></small
                    ></span
                  >
                </button>
                <a v-else class="paper-main" :href="withBase(file.href)" download>
                  <span class="paper-symbol archive"><ReaderIcon name="archive" /></span>
                  <span class="paper-name"
                    >{{ file.title
                    }}<small
                      >{{ file.format
                      }}<template v-if="file.role"> · {{ file.role }}</template></small
                    ></span
                  >
                </a>
                <button
                  v-if="supportsPreview(file)"
                  type="button"
                  class="paper-action"
                  :aria-label="'预览' + file.title"
                  @click="choose(file, true)"
                >
                  预览
                </button>
                <a
                  :href="withBase(file.href)"
                  download
                  class="paper-action"
                  :aria-label="'下载' + file.title"
                  ><ReaderIcon name="download"
                /></a>
              </div>
            </div>
          </article>
        </div>
      </div>
      <div v-if="selected" class="material-reading">
        <MaterialPreview ref="preview" :file="selected" :key="selected.href" />
      </div>
    </div>
    <p v-else>暂无资料。</p>
  </section>
</template>
<style scoped>
.material-library {
  --paper-bg: var(--vp-c-bg, white);
  --paper-ink: var(--vp-c-text-1, #17171a);
  --paper-quiet: var(--vp-c-text-2, #66666d);
  --paper-line: var(--vp-c-divider, #e3e3e7);
  --paper-blue: var(--vp-c-brand-1, #245abc);
  container: library / inline-size;
  font-size: 15px;
  line-height: 1.5;
  color: var(--paper-ink);
}
:global(#scs-air .material-library) {
  --paper-bg: #fff;
  --paper-ink: #1c1c20;
  --paper-quiet: #62626a;
  --paper-line: #e3e3e8;
  --paper-blue: #2456ac;
}
.material-layout {
  display: grid;
  gap: clamp(24px, 3.1cqi, 40px);
  align-items: start;
  grid-template-columns: minmax(0, 1fr);
}
.material-shelf {
  min-width: 0;
}
.material-reading {
  min-width: 0;
  position: sticky;
  top: 20px;
}
.material-shelf :is(button, a) {
  text-decoration: none;
  cursor: pointer;
  color: inherit;
  font: inherit;
}
.resource-tabs {
  position: relative;
  isolation: isolate;
  display: flex;
  padding: 4px;
  background: color-mix(in srgb, var(--paper-line) 58%, transparent);
  border-radius: 14px;
  margin: 0 0 26px;
}
.resource-tabs :deep(.air-sweep) {
  position: absolute;
  left: 0;
  top: 4px;
  bottom: 4px;
}
.resource-tabs button {
  min-width: 0;
  flex: 1;
  min-height: 38px;
  white-space: nowrap;
  text-align: center;
  padding: 0;
  color: var(--paper-quiet);
  font-size: 14px;
  font-weight: 500;
}
.resource-tabs button[aria-pressed='true'] {
  color: var(--paper-ink);
  font-weight: 640;
}
.resource-set + .resource-set {
  margin-top: 27px;
}
.resource-set > header {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
}
.resource-set > header span {
  font-size: 12px;
  color: var(--paper-quiet);
  flex-shrink: 0;
}
.resource-set h3 {
  font-size: 17px;
  font-weight: 620;
  line-height: 1.45;
  margin: 0;
  color: var(--paper-ink);
  padding: 0;
}
.resource-set p {
  margin: 5px 0 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--paper-quiet);
}
.resource-papers {
  display: grid;
  gap: 7px;
  margin-top: 13px;
}
.paper-row {
  display: flex;
  align-items: center;
  border: 1px solid var(--paper-line);
  border-radius: 14px;
  padding: 3px 6px 3px 13px;
  transition:
    background 0.18s,
    border-color 0.18s;
}
.paper-row:hover {
  border-color: color-mix(in srgb, var(--paper-line), var(--paper-ink) 26%);
}
.paper-row.selected {
  background: color-mix(in srgb, var(--paper-blue) 5%, var(--paper-bg));
  border-color: color-mix(in srgb, var(--paper-blue) 47%, var(--paper-line));
}
.paper-row .paper-main {
  display: flex;
  align-items: center;
  text-align: left;
  gap: 12px;
  flex: 1;
  min-width: 0;
  min-height: 65px;
  padding-block: 9px;
}
.paper-symbol {
  display: grid;
  place-items: center;
  border-radius: 9px;
  width: 35px;
  height: 41px;
  flex-shrink: 0;
  color: #b5473a;
  background: #fbebea;
}
.paper-symbol svg {
  width: 23px;
  height: 23px;
  stroke-width: 1.5;
}
.paper-symbol.archive {
  color: #875114;
  background: #fbefd9;
}
.paper-name {
  font-size: 15px;
  font-weight: 550;
  line-height: 1.48;
  overflow-wrap: anywhere;
}
.paper-name small {
  display: block;
  color: var(--paper-quiet);
  font-size: 12px;
  margin-top: 4px;
  font-weight: 400;
}
.paper-row .paper-action {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 42px;
  height: 42px;
  padding: 0;
  font-size: 14px;
  border-radius: 10px;
  color: var(--paper-blue);
}
.paper-row .paper-action:hover {
  background: color-mix(in srgb, var(--paper-blue) 8%, transparent);
}
@container library (min-width:840px) {
  .material-layout.has-preview {
    grid-template-columns: minmax(348px, 36%) minmax(0, 1fr);
  }
}
@container library (max-width:839px) {
  .material-layout {
    gap: 21px;
  }
  .material-reading {
    position: static;
  }
  .resource-tabs {
    margin-bottom: 20px;
  }
  .resource-tabs button {
    min-height: 40px;
  }
  .paper-action {
    min-height: 44px;
  }
  .paper-row .paper-main {
    gap: 9px;
  }
}
@container library (max-width:370px) {
  .paper-row {
    padding: 2px 2px 2px 9px;
  }
  .paper-symbol {
    width: 27px;
    height: 33px;
  }
  .paper-symbol svg {
    width: 19px;
    height: 19px;
  }
  .paper-name {
    font-size: 14px;
  }
  .resource-tabs button {
    font-size: 13px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .resource-sections {
    animation: papers-in 0.22s ease-out;
  }
  @keyframes papers-in {
    from {
      opacity: 0.45;
      transform: translateY(3px);
    }
  }
}
</style>
