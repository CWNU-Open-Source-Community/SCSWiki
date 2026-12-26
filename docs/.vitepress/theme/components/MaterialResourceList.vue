<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { courseMaterials, type MaterialCategory, type MaterialFile } from '../../materials';
import { data as materialSizes } from '../../materials-sizes.data';
import SelectionMarker from '../home/SelectionMarker.vue';
import '../home/library.css';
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
const supportsPreview = (file: MaterialFile) => /\.pdf$/i.test(file.href);
const active = computed(
  () =>
    groups.value.find((group) => group.title === current.value) ??
    groups.value.find((group) =>
      group.resources.some((resource) => resource.files.some(supportsPreview)),
    ) ??
    groups.value[0],
);
const query = ref('');
const search = ref<HTMLInputElement>();
const mounted = ref(false);
const files = computed(() => active.value?.resources.flatMap((resource) => resource.files) ?? []);
const activeHasPreview = computed(() => files.value.some(supportsPreview));
function isMobileViewport() {
  if (typeof window === 'undefined') return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(max-width: 767px)').matches;
  }
  return window.innerWidth < 768;
}
function defaultPreviewFile() {
  return mounted.value && !isMobileViewport() ? files.value.find(supportsPreview) : undefined;
}
function formatFileSize(bytes?: number) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) {
    return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
  }
  return `${(kb / 1024).toFixed(1)} MB`;
}
const searchTerm = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const sections = computed(() => {
  const term = searchTerm(query.value);
  const courseTitle = props.course ? courseMaterials[props.course].title : '';
  return (
    active.value?.resources.flatMap((resource) => {
      const matches = resource.files.filter((file) =>
        searchTerm([resource.title, file.title, file.role, file.format].join(' ')).includes(term),
      );
      if (!matches.length) return [];
      const description =
        resource.description === resource.title + '。' ? '' : resource.description;
      // Single-file entries often repeat the title in all three fields.
      const suffix = resource.title.startsWith(courseTitle)
        ? resource.title.slice(courseTitle.length).trim()
        : '';
      const heading = suffix && !/^[a-z]/i.test(suffix) ? suffix : resource.title;
      const titled =
        resource.files.length > 1 ||
        (resource.title !== matches[0].title && heading !== matches[0].title);
      return [{ ...resource, heading: titled ? heading : '', description, files: matches }];
    }) ?? []
  );
});
// Archive-only categories have no inline reader. Link directly to the other documents in this course.
const otherPapers = computed(() =>
  groups.value
    .filter((group) => group !== active.value)
    .flatMap((group) =>
      group.resources.flatMap((resource) =>
        resource.files.filter(supportsPreview).map((file) => ({
          group,
          file,
          label: resource.files.length === 1 ? resource.title : file.title,
        })),
      ),
    ),
);
function fileInfo(file: MaterialFile, status?: string) {
  const size = formatFileSize(file.size ?? materialSizes?.[file.href]);
  const role =
    file.role && file.role !== '文档' && !file.title.includes(file.role) ? file.role : '';
  return [file.format, size, role, status].filter(Boolean).join(' · ');
}
watch(
  [groups, () => props.initialGroup],
  () => {
    current.value = props.initialGroup ?? '';
  },
  { immediate: true },
);
watch(active, () => {
  query.value = '';
  selected.value = defaultPreviewFile();
});
onMounted(() => {
  mounted.value = true;
  if (!selected.value) {
    selected.value = defaultPreviewFile();
  }
});

async function choose(file: MaterialFile, expand = false) {
  selected.value = file;
  await nextTick();
  if (expand) preview.value?.expand();
}
async function showPaper(group: MaterialCategory, file: MaterialFile) {
  current.value = group.title;
  await nextTick();
  await choose(file);
  library.value?.querySelector<HTMLButtonElement>('.selected .paper-main')?.focus();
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
        <div v-if="props.course" class="library-upload-bar">
          <a class="library-upload" :href="withBase('/contribute/material?course=' + props.course)">
            <ReaderIcon name="upload" />
            <span>上传资料</span>
          </a>
        </div>
        <label v-if="files.length >= 8" class="library-filter">
          <ReaderIcon name="search" />
          <input
            ref="search"
            v-model="query"
            type="search"
            placeholder="搜索本分类中的文件"
            aria-label="搜索本分类中的文件"
            autocomplete="off"
            @keydown.esc.stop="query = ''"
          />
        </label>
        <p v-if="!sections.length" class="resource-empty" role="status">
          没有匹配的文件。<button
            type="button"
            @click="
              query = '';
              search?.focus();
            "
          >
            清除搜索
          </button>
        </p>
        <div v-else :key="active.title" class="resource-sections">
          <article
            v-for="resource in sections"
            :key="resource.title"
            class="resource-set"
            :aria-label="resource.title"
          >
            <header v-if="resource.heading">
              <h3>{{ resource.heading }}</h3>
              <span v-if="resource.status">{{ resource.status }}</span>
            </header>
            <p v-if="resource.description">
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
                    }}<small>{{
                      fileInfo(file, resource.heading ? undefined : resource.status)
                    }}</small></span
                  >
                </button>
                <a v-else class="paper-main" :href="withBase(file.href)" download>
                  <span class="paper-symbol archive"><ReaderIcon name="archive" /></span>
                  <span class="paper-name"
                    >{{ file.title
                    }}<small>{{
                      fileInfo(file, resource.heading ? undefined : resource.status)
                    }}</small></span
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
      <p v-else-if="activeHasPreview && mounted" class="mobile-preview-hint">
        移动端默认不自动下载大体积 PDF，点击上方资料或“预览”即可按需在线阅读。
      </p>
      <nav
        v-else-if="!activeHasPreview && otherPapers.length"
        class="other-papers"
        aria-label="本课程的其他资料"
      >
        <h3>本课程的其他资料</h3>
        <button
          v-for="{ group, file, label } in otherPapers"
          :key="file.href"
          type="button"
          @click="showPaper(group, file)"
        >
          <ReaderIcon name="file" />{{ label }}<ReaderIcon name="next" />
        </button>
      </nav>
    </div>
    <div v-else class="material-empty-state">
      <p>暂无资料。</p>
      <a
        v-if="props.course"
        class="library-upload"
        :href="withBase('/contribute/material?course=' + props.course)"
      >
        <ReaderIcon name="upload" />
        <span>上传资料</span>
      </a>
    </div>
  </section>
</template>
<style scoped>
.material-library {
  container: library / inline-size;
  font-size: 15px;
  line-height: 1.5;
  color: var(--inside-ink);
}
.material-layout {
  display: grid;
  gap: clamp(24px, 2.4cqi, 34px);
  align-items: start;
  grid-template-columns: minmax(0, 1fr);
}
.material-shelf {
  min-width: 0;
}
.mobile-preview-hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--inside-muted);
}
.other-papers {
  border-top: 1px solid var(--inside-line);
  padding-top: 20px;
}
.other-papers button {
  display: flex;
  gap: 12px;
  align-items: center;
  width: 100%;
  min-height: 56px;
  padding: 10px 0;
  border-bottom: 1px solid var(--inside-line);
  color: var(--inside-accent);
  text-align: left;
  font-weight: 520;
}
.other-papers button:hover {
  color: var(--inside-deep);
}
.other-papers svg {
  flex: none;
}
.other-papers svg:last-child {
  margin-left: auto;
  width: 16px;
}
.material-shelf .library-filter {
  margin-bottom: 18px;
}
.library-upload-bar {
  display: flex;
  justify-content: flex-end;
  margin: -4px 0 14px;
}
.material-shelf > .library-upload-bar:first-child {
  margin-top: 0;
}
.material-empty-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 16px;
}
.material-empty-state p {
  margin: 0;
  color: var(--inside-muted);
}
.material-library .library-upload {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 6px 14px;
  border-radius: 10px;
  border: 1px solid var(--inside-line);
  background: var(--inside-paper);
  color: var(--inside-accent);
  font-size: 14px;
  font-weight: 560;
  text-decoration: none;
  transition:
    background-color 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;
}
.material-library .library-upload:hover {
  background: var(--inside-soft);
  border-color: color-mix(in srgb, var(--inside-accent) 36%, var(--inside-line));
  color: var(--inside-deep);
}
.material-library .library-upload svg {
  width: 17px;
  height: 17px;
  flex: none;
}
.material-shelf .resource-empty {
  color: var(--inside-muted);
  font-size: 15px;
  margin: 0;
}
.material-shelf .resource-empty button {
  min-height: 44px;
  color: var(--inside-accent);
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
  background: color-mix(in srgb, var(--inside-line) 58%, transparent);
  border-radius: 14px;
  margin: 0 0 18px;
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
  color: var(--inside-muted);
  font-size: 14px;
  font-weight: 500;
}
.resource-tabs button[aria-pressed='true'] {
  color: var(--inside-ink);
  font-weight: 640;
}
.resource-set + .resource-set {
  margin-top: 22px;
}
.resource-set > header {
  display: flex;
  gap: 8px;
  align-items: baseline;
  justify-content: space-between;
}
.resource-set > header span {
  font-size: 12px;
  color: var(--inside-muted);
  flex-shrink: 0;
}
.resource-set h3,
.other-papers h3 {
  font-size: 18px;
  font-weight: 620;
  text-wrap: pretty;
  line-height: 1.45;
  margin: 0;
  color: var(--inside-ink);
  padding: 0;
}
.resource-set p {
  margin: 5px 0 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--inside-muted);
}
.resource-papers {
  background: var(--inside-paper);
  border: 1px solid var(--inside-line);
  border-radius: 16px;
}
.resource-set :is(p, header) + .resource-papers {
  margin-top: 11px;
}
.paper-row {
  display: flex;
  align-items: center;
  padding: 2px 6px 2px 14px;
  transition: background-color 0.18s;
}
.paper-row:first-child {
  border-radius: 15px 15px 0 0;
}
.paper-row:last-child {
  border-bottom-left-radius: 15px;
  border-bottom-right-radius: 15px;
}
.paper-row + .paper-row {
  border-top: 1px solid var(--inside-line);
}
.paper-row:hover {
  background: color-mix(in srgb, var(--inside-soft) 50%, transparent);
}
.paper-row.selected {
  background: var(--inside-soft);
  box-shadow: inset 3px 0 var(--inside-accent);
}
.paper-row .paper-main {
  display: flex;
  align-items: center;
  text-align: left;
  gap: 12px;
  flex: 1;
  min-width: 0;
  min-height: 62px;
  padding-block: 9px;
}
.paper-symbol {
  display: grid;
  place-items: center;
  flex: none;
  color: var(--inside-accent);
}
.paper-symbol svg {
  width: 25px;
  height: 25px;
  stroke-width: 1.5;
}
.paper-symbol.archive {
  color: var(--inside-deep);
}
.paper-name {
  font-size: 15px;
  font-weight: 560;
  line-height: 1.48;
  overflow-wrap: anywhere;
}
.paper-name small {
  display: block;
  color: var(--inside-muted);
  font-size: 12px;
  margin-top: 2px;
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
  color: var(--inside-accent);
}
.paper-row .paper-action:hover {
  background: color-mix(in srgb, var(--inside-accent) 8%, transparent);
}
@container library (min-width:840px) {
  .material-layout.has-preview {
    grid-template-columns: minmax(348px, 35%) minmax(0, 1fr);
  }
  .material-layout:has(.other-papers) {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
    gap: 6cqi;
  }
  .other-papers {
    border-top: 0;
    padding-top: 10px;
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
