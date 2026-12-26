<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import type { UploadPolicy } from '@scswiki/shared/upload-policy';
import ReaderIcon from '../../components/ReaderIcon.vue';
import type { UploadItem } from '../composables/useUpload';

const props = defineProps<{
  items: readonly UploadItem[];
  policy: UploadPolicy;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  add: [files: File[]];
  retry: [id: string];
  cancel: [id: string];
  remove: [id: string];
}>();

defineSlots<{
  'item-meta'?(props: { item: UploadItem; index: number }): unknown;
}>();

const uid = useId();
const inputId = `scs-file-input-${uid}`;
const fileInputRef = ref<HTMLInputElement | null>(null);
const dragOver = ref(false);
const liveAnnouncement = ref('');
const announcedStateByLocalId = new Map<string, string>();

const acceptAttr = computed(() =>
  Object.keys(props.policy.types)
    .map((ext) => `.${ext}`)
    .join(','),
);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function progressPercent(item: UploadItem): number {
  return Math.max(0, Math.min(100, Math.round(item.progress * 100)));
}

function isUploadingPhase(phase: UploadItem['phase']): boolean {
  return phase === 'hashing' || phase === 'requesting' || phase === 'uploading';
}

function isScanningPhase(phase: UploadItem['phase']): boolean {
  return phase === 'verifying' || phase === 'scanning';
}

watch(
  () =>
    props.items.map((item) => ({
      localId: item.localId,
      name: item.name,
      phase: item.phase,
      step: Math.floor(progressPercent(item) / 25) * 25,
      error: item.error,
    })),
  (snapshots) => {
    const activeIds = new Set(snapshots.map((s) => s.localId));
    for (const oldId of announcedStateByLocalId.keys()) {
      if (!activeIds.has(oldId)) {
        announcedStateByLocalId.delete(oldId);
      }
    }

    for (const snap of snapshots) {
      let token = '';
      let message = '';

      if (snap.phase === 'uploading' && snap.step >= 25) {
        token = `uploading:${snap.step}`;
        message = `${snap.name} 上传进度 ${snap.step}%`;
      } else if (snap.phase === 'verifying' || snap.phase === 'scanning') {
        token = 'scanning';
        message = `${snap.name} 正在校验文件安全`;
      } else if (snap.phase === 'ready') {
        token = 'ready';
        message = `${snap.name} 已安全上传至云端`;
      } else if (snap.phase === 'failed') {
        token = `failed:${snap.error ?? ''}`;
        message = `${snap.name} 上传失败：${snap.error ?? '请检查后重试'}`;
      } else if (snap.phase === 'cancelled') {
        token = 'cancelled';
        message = `${snap.name} 已取消上传`;
      }

      if (token && announcedStateByLocalId.get(snap.localId) !== token) {
        announcedStateByLocalId.set(snap.localId, token);
        liveAnnouncement.value = message;
      }
    }
  },
  { deep: true },
);

function openFilePicker(): void {
  if (props.disabled) return;
  fileInputRef.value?.click();
}

function handleInputChange(event: Event): void {
  const input = event.target as HTMLInputElement | null;
  if (!input?.files || input.files.length === 0) return;
  const selected = Array.from(input.files);
  input.value = '';
  if (!props.disabled && selected.length > 0) {
    emit('add', selected);
  }
}

function handleDragOver(event: DragEvent): void {
  if (props.disabled) return;
  event.preventDefault();
  dragOver.value = true;
}

function handleDragLeave(event: DragEvent): void {
  const currentTarget = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (currentTarget && related && currentTarget.contains(related)) {
    return;
  }
  dragOver.value = false;
}

function handleDrop(event: DragEvent): void {
  event.preventDefault();
  dragOver.value = false;
  if (props.disabled) return;
  const dropped = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
  if (dropped.length > 0) {
    emit('add', dropped);
  }
}
</script>

<template>
  <div
    class="scs-upload-zone scs-uploader"
    :class="{ 'is-dragover': dragOver, 'is-disabled': disabled }"
    @dragenter.prevent="handleDragOver"
    @dragover.prevent="handleDragOver"
    @dragleave="handleDragLeave"
    @drop="handleDrop"
  >
    <input
      :id="inputId"
      ref="fileInputRef"
      type="file"
      multiple
      :accept="acceptAttr"
      :disabled="disabled"
      aria-label="选择上传资料文件"
      class="scs-visually-hidden"
      tabindex="-1"
      @change="handleInputChange"
    />

    <button
      type="button"
      class="scs-uploader__trigger"
      :disabled="disabled"
      @click="openFilePicker"
    >
      <span class="scs-uploader__icon" aria-hidden="true">
        <ReaderIcon name="upload" />
      </span>
      <span class="scs-uploader__prompt">拖拽文件到此处，或点击选择 PDF / ZIP / 文档</span>
      <span class="scs-uploader__hint">
        支持 PDF、ZIP、Office 文档、图片与 Markdown/TXT（单次最多
        {{ policy.maxFilesPerSubmission }} 个文件，PDF/Office ≤ 50 MB，ZIP ≤ 100 MB）
      </span>
    </button>

    <div class="scs-visually-hidden" role="status" aria-live="polite">
      {{ liveAnnouncement }}
    </div>

    <ul v-if="items.length > 0" class="scs-uploader__list" role="list">
      <li
        v-for="(item, index) in items"
        :key="item.localId"
        class="scs-upload-item scs-uploader__row"
        :class="{
          'is-ready': item.phase === 'ready',
          'is-failed': item.phase === 'failed' || item.phase === 'cancelled',
        }"
      >
        <div class="scs-uploader__row-top">
          <div class="scs-uploader__file-info">
            <span class="scs-uploader__file-icon" aria-hidden="true">
              <ReaderIcon
                :name="
                  item.phase === 'ready'
                    ? 'check'
                    : item.phase === 'failed' || item.phase === 'cancelled'
                      ? 'alert'
                      : 'file'
                "
              />
            </span>
            <strong class="scs-uploader__name">{{ item.name }}</strong>
            <span class="scs-uploader__size scs-tabular">{{ formatBytes(item.size) }}</span>

            <span v-if="item.phase === 'ready'" class="scs-uploader__status is-ready">
              已安全上传至云端
            </span>
            <span v-else-if="isScanningPhase(item.phase)" class="scs-uploader__status is-scanning">
              正在校验文件安全…
            </span>
            <span v-else-if="item.phase === 'hashing'" class="scs-uploader__status">
              正在计算 SHA-256 校验值…
            </span>
            <span v-else-if="item.phase === 'requesting'" class="scs-uploader__status">
              正在申请直传通道…
            </span>
          </div>

          <div class="scs-uploader__actions">
            <template v-if="isUploadingPhase(item.phase)">
              <div class="scs-uploader__progress-wrap">
                <progress
                  class="scs-uploader__progress"
                  :value="progressPercent(item)"
                  max="100"
                  :aria-label="`${item.name} 上传进度`"
                />
                <span class="scs-uploader__percent scs-tabular">{{ progressPercent(item) }}%</span>
              </div>
              <button
                type="button"
                class="scs-uploader__btn"
                :disabled="disabled"
                @click.stop="emit('cancel', item.localId)"
              >
                取消
              </button>
            </template>

            <template v-else-if="item.phase === 'failed' || item.phase === 'cancelled'">
              <button
                type="button"
                class="scs-uploader__btn scs-uploader__btn--retry"
                :disabled="disabled"
                @click.stop="emit('retry', item.localId)"
              >
                重试
              </button>
              <button
                type="button"
                class="scs-uploader__btn scs-uploader__btn--danger"
                :disabled="disabled"
                @click.stop="emit('remove', item.localId)"
              >
                移除
              </button>
            </template>

            <template v-else>
              <button
                type="button"
                class="scs-uploader__btn scs-uploader__btn--danger"
                :disabled="disabled"
                @click.stop="emit('remove', item.localId)"
              >
                移除
              </button>
            </template>
          </div>
        </div>

        <p v-if="item.phase === 'failed' || item.phase === 'cancelled'" class="scs-uploader__error">
          {{ item.error || '上传已取消，可点击“重试”重新上传或将其移除。' }}
        </p>

        <div v-if="$slots['item-meta'] && item.phase === 'ready'" class="scs-uploader__meta">
          <slot name="item-meta" :item="item" :index="index" />
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.scs-uploader {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
}

.scs-uploader.is-disabled {
  opacity: 0.65;
}

.scs-uploader__trigger {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 84px;
  padding: 12px 16px;
  border: 0;
  border-radius: var(--scs-radius-upload-item);
  background: transparent;
  color: var(--scs-text-primary);
  font-family: var(--scs-font-sans);
  text-align: center;
  cursor: pointer;
}

.scs-uploader__trigger:disabled {
  cursor: not-allowed;
}

.scs-uploader__trigger:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: 2px;
}

.scs-uploader__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--scs-brand);
}

.scs-uploader__prompt {
  font-size: 14px;
  font-weight: 600;
  color: var(--scs-text-primary);
  line-height: 1.4;
}

.scs-uploader__hint {
  font-size: 12.5px;
  color: var(--scs-text-subtle);
  line-height: 1.45;
  max-width: 60ch;
}

.scs-uploader__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

/* Nested 5px radius (--scs-radius-upload-item) inside 8px dashed dropzone */
.scs-uploader__row {
  margin: 0 !important;
  border-radius: var(--scs-radius-upload-item);
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.scs-uploader__row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  width: 100%;
}

.scs-uploader__file-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
  flex: 1 1 220px;
}

.scs-uploader__file-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--scs-text-secondary);
}

.scs-uploader__row.is-ready .scs-uploader__file-icon {
  color: var(--scs-success-text);
}

.scs-uploader__row.is-failed .scs-uploader__file-icon {
  color: var(--scs-danger-text);
}

.scs-uploader__name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--scs-text-primary);
  overflow-wrap: anywhere;
}

.scs-uploader__size {
  font-size: 12.5px;
  color: var(--scs-text-subtle);
}

.scs-uploader__status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--scs-text-secondary);
}

.scs-uploader__status.is-ready {
  color: var(--scs-success-text);
}

.scs-uploader__status.is-scanning {
  color: var(--scs-info-text);
}

.scs-uploader__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.scs-uploader__progress-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* Modern Web Guidance: custom <progress> styling with separate WebKit & Moz rules */
.scs-uploader__progress {
  appearance: none;
  border: 0 solid;
  overflow: clip;
  width: 112px;
  height: 8px;
  border-radius: 9999px;
  background: var(--scs-line);
}

.scs-uploader__progress::-webkit-progress-bar {
  background: transparent;
}

.scs-uploader__progress::-webkit-progress-value {
  background: var(--scs-brand);
  border-radius: 9999px;
  transition: inline-size 0.2s ease;
}

.scs-uploader__progress::-moz-progress-bar {
  background: var(--scs-brand);
  border-radius: 9999px;
  transition: inline-size 0.2s ease;
}

.scs-uploader__percent {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--scs-brand);
  min-width: 36px;
  text-align: right;
}

.scs-uploader__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 3px 10px;
  border: 1px solid var(--scs-line-strong);
  border-radius: var(--scs-radius-tag);
  background: var(--scs-bg-page);
  color: var(--scs-text-secondary);
  font-family: var(--scs-font-sans);
  font-size: 12.5px;
  font-weight: 560;
  cursor: pointer;
}

.scs-uploader__btn:hover:not(:disabled) {
  border-color: var(--scs-brand);
  color: var(--scs-brand);
}

.scs-uploader__btn:focus-visible {
  outline: 2px solid var(--scs-brand);
  outline-offset: 2px;
}

.scs-uploader__btn--retry {
  border-color: var(--scs-brand-border);
  background: var(--scs-brand-soft);
  color: var(--scs-brand);
}

.scs-uploader__btn--danger {
  border-color: var(--scs-danger-border);
  color: var(--scs-danger-text);
}

.scs-uploader__btn--danger:hover:not(:disabled) {
  background: var(--scs-danger-bg);
  border-color: var(--scs-danger);
  color: var(--scs-danger-text);
}

.scs-uploader__error {
  margin: 0 !important;
  color: var(--scs-danger-text) !important;
  font-size: 12.5px !important;
  line-height: 1.45 !important;
}

.scs-uploader__meta {
  padding-top: 8px;
  border-top: 1px dashed var(--scs-success-border);
}

@media (max-width: 760px) {
  .scs-uploader__btn {
    min-height: 40px;
    padding: 6px 12px;
  }
}
</style>
