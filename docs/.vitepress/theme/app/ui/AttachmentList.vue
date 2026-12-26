<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AdminSubmissionDetail } from '@scswiki/shared/contracts/admin';
import {
  attachmentDownloadResponseSchema,
  type AttachmentRejectCode,
} from '@scswiki/shared/contracts/attachments';
import { ROUTES } from '@scswiki/shared/routes';
import { ApiError, useApi } from '../../api/client';
import { downloadCrossOriginFile } from '../../api/download';
import AsyncButton from './AsyncButton.vue';
import { formatBytes } from './ReviewShell.vue';

export type AdminAttachmentItem = AdminSubmissionDetail['submission']['attachments'][number];

const props = withDefaults(
  defineProps<{
    attachments: AdminAttachmentItem[];
    compact?: boolean;
  }>(),
  {
    compact: false,
  },
);

const REJECT_CODE_LABELS: Record<AttachmentRejectCode, string> = {
  type_mismatch: '文件实际类型与扩展名不符',
  hash_mismatch: 'SHA-256 哈希校验不一致',
  archive_encrypted: '不支持加密压缩包',
  archive_too_many_entries: '压缩包内文件数量超出限制',
  archive_too_large: '压缩包解压体积超出限制',
  archive_ratio: '压缩比异常（疑似压缩炸弹）',
  archive_path: '压缩包内包含不安全路径',
  archive_forbidden_file: '压缩包内包含禁止的可执行文件',
  archive_nested: '不支持多层嵌套压缩包',
  malware: '安全扫描拦截可疑文件',
  corrupt: '文件损坏无法解析',
};

const pendingId = ref<string | null>(null);
const cooldownById = ref<Record<string, number>>({});
const errorMessage = ref('');
const statusMessage = ref('');
const detailsExpanded = ref(false);

const firstAttachment = computed(() => props.attachments[0] ?? null);

function isPreviewableInline(att: AdminAttachmentItem): boolean {
  const mime = att.scan?.detectedMime?.toLowerCase() ?? '';
  if (mime === 'application/pdf' || mime.startsWith('image/')) {
    return true;
  }
  return /\.(?:pdf|png|jpe?g|webp|svg)$/i.test(att.fileName);
}

async function handleOpenAttachment(att: AdminAttachmentItem): Promise<void> {
  if (pendingId.value) return;
  pendingId.value = att.id;
  errorMessage.value = '';
  statusMessage.value = '';

  try {
    const res = await useApi().request(ROUTES.adminAttachmentDownload(att.id), {
      method: 'GET',
      schema: attachmentDownloadResponseSchema,
    });

    if (typeof window !== 'undefined') {
      if (isPreviewableInline(att)) {
        const opened = window.open(res.url, '_blank', 'noopener,noreferrer');
        if (!opened) {
          await downloadCrossOriginFile(res.url, att.fileName);
        }
      } else {
        await downloadCrossOriginFile(res.url, att.fileName);
      }
    }
    statusMessage.value = `已获取临时安全链接（${att.fileName}）。`;
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.retryAfterSeconds) {
        cooldownById.value = {
          ...cooldownById.value,
          [att.id]: err.retryAfterSeconds,
        };
      }
      errorMessage.value = err.message;
    } else {
      errorMessage.value = '获取附件临时下载链接失败，请稍后重试。';
    }
  } finally {
    pendingId.value = null;
  }
}
</script>

<template>
  <div v-if="attachments.length > 0" class="scs-admin-attachments">
    <!-- Compact single/multi-attachment header entry matching review-console-desktop-v01.jpg -->
    <div v-if="compact && firstAttachment" class="scs-admin-attachments__compact-wrap">
      <div class="scs-admin-attachments__compact-row">
        <AsyncButton
          type="button"
          kind="secondary"
          class="scs-admin-attachments__quick-btn"
          :pending="pendingId === firstAttachment.id"
          :cooldown="cooldownById[firstAttachment.id] ?? 0"
          @click="handleOpenAttachment(firstAttachment)"
        >
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6" />
          </svg>
          <span class="scs-admin-attachments__quick-text">
            安全预览附件：{{ firstAttachment.fileName }}
            <span class="scs-tabular">({{ formatBytes(firstAttachment.sizeBytes) }})</span>
          </span>
          <span
            v-if="firstAttachment.scan?.av === 'clean'"
            class="scs-tag scs-tag--success scs-admin-attachments__av"
          >
            安全扫描通过
          </span>
          <span
            v-else-if="firstAttachment.scan?.av === 'not_configured'"
            class="scs-tag scs-tag--warning scs-admin-attachments__av"
          >
            未进行病毒扫描
          </span>
          <span v-else class="scs-tag scs-admin-attachments__av">扫描核验中</span>
        </AsyncButton>

        <button
          type="button"
          class="scs-btn scs-btn--secondary scs-admin-attachments__toggle"
          :aria-expanded="detailsExpanded"
          @click="detailsExpanded = !detailsExpanded"
        >
          {{
            attachments.length > 1
              ? `全部 ${attachments.length} 份附件与扫描详情`
              : detailsExpanded
                ? '收起扫描详情'
                : '扫描详情'
          }}
        </button>
      </div>

      <ul
        v-if="detailsExpanded"
        class="scs-admin-attachments__list is-dropdown"
        role="list"
        aria-label="附件安全扫描清单"
      >
        <li v-for="att in attachments" :key="att.id" class="scs-admin-attachments__item">
          <div class="scs-admin-attachments__info">
            <div class="scs-admin-attachments__name-row">
              <strong class="scs-admin-attachments__filename">{{ att.fileName }}</strong>
              <span class="scs-mono scs-admin-attachments__size">{{
                formatBytes(att.sizeBytes)
              }}</span>
              <span v-if="att.scan?.av === 'clean'" class="scs-tag scs-tag--success">
                安全扫描通过
              </span>
              <span v-else-if="att.scan?.av === 'not_configured'" class="scs-tag scs-tag--warning">
                未进行病毒扫描
              </span>
              <span v-else class="scs-tag">正在安全扫描…</span>
              <span v-if="att.rejectCode" class="scs-tag scs-tag--danger">
                {{ REJECT_CODE_LABELS[att.rejectCode] }}
              </span>
            </div>

            <div class="scs-admin-attachments__scan-meta">
              <template v-if="att.scan">
                <span class="scs-mono">MIME: {{ att.scan.detectedMime ?? '未识别' }}</span>
                <span>·</span>
                <span
                  :class="
                    att.scan.sha256Verified
                      ? 'scs-admin-attachments__ok'
                      : 'scs-admin-attachments__warn'
                  "
                >
                  {{ att.scan.sha256Verified ? 'SHA-256 校验通过' : 'SHA-256 未校验' }}
                </span>
                <template v-if="att.scan.entries !== null">
                  <span>·</span>
                  <span class="scs-tabular">ZIP 条目 {{ att.scan.entries }} 项</span>
                </template>
                <template v-if="att.scan.inflatedBytes !== null">
                  <span>·</span>
                  <span class="scs-tabular"
                    >解压体积 {{ formatBytes(att.scan.inflatedBytes) }}</span
                  >
                </template>
              </template>
              <span v-else>安全扫描尚未完成，请待扫描完成后再通过审核。</span>
            </div>
          </div>

          <AsyncButton
            type="button"
            kind="secondary"
            :pending="pendingId === att.id"
            :cooldown="cooldownById[att.id] ?? 0"
            @click="handleOpenAttachment(att)"
          >
            安全预览 / 下载附件
          </AsyncButton>
        </li>
      </ul>
    </div>

    <!-- Full list mode -->
    <ul v-else class="scs-admin-attachments__list" role="list" aria-label="附件安全扫描清单">
      <li v-for="att in attachments" :key="att.id" class="scs-admin-attachments__item">
        <div class="scs-admin-attachments__info">
          <div class="scs-admin-attachments__name-row">
            <strong class="scs-admin-attachments__filename">{{ att.fileName }}</strong>
            <span class="scs-mono scs-admin-attachments__size">{{
              formatBytes(att.sizeBytes)
            }}</span>
            <span v-if="att.scan?.av === 'clean'" class="scs-tag scs-tag--success">
              安全扫描通过
            </span>
            <span v-else-if="att.scan?.av === 'not_configured'" class="scs-tag scs-tag--warning">
              未进行病毒扫描
            </span>
            <span v-else class="scs-tag">正在安全扫描…</span>
            <span v-if="att.rejectCode" class="scs-tag scs-tag--danger">
              {{ REJECT_CODE_LABELS[att.rejectCode] }}
            </span>
          </div>

          <div class="scs-admin-attachments__scan-meta">
            <template v-if="att.scan">
              <span class="scs-mono">MIME: {{ att.scan.detectedMime ?? '未识别' }}</span>
              <span>·</span>
              <span
                :class="
                  att.scan.sha256Verified
                    ? 'scs-admin-attachments__ok'
                    : 'scs-admin-attachments__warn'
                "
              >
                {{ att.scan.sha256Verified ? 'SHA-256 校验通过' : 'SHA-256 未校验' }}
              </span>
              <template v-if="att.scan.entries !== null">
                <span>·</span>
                <span class="scs-tabular">ZIP 条目 {{ att.scan.entries }} 项</span>
              </template>
              <template v-if="att.scan.inflatedBytes !== null">
                <span>·</span>
                <span class="scs-tabular">解压体积 {{ formatBytes(att.scan.inflatedBytes) }}</span>
              </template>
            </template>
            <span v-else>安全扫描尚未完成，请待扫描完成后再通过审核。</span>
          </div>
        </div>

        <AsyncButton
          type="button"
          kind="secondary"
          :pending="pendingId === att.id"
          :cooldown="cooldownById[att.id] ?? 0"
          @click="handleOpenAttachment(att)"
        >
          安全预览 / 下载附件
        </AsyncButton>
      </li>
    </ul>

    <p v-if="errorMessage" role="alert" class="scs-admin-attachments__error">
      {{ errorMessage }}
    </p>
    <p v-else-if="statusMessage" role="status" class="scs-visually-hidden">
      {{ statusMessage }}
    </p>
  </div>
</template>

<style>
.scs-admin-attachments {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.scs-admin-attachments__compact-wrap {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  min-width: 0;
}

.scs-admin-attachments__compact-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px;
}

.scs-admin-console .scs-admin-attachments__quick-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 5px 10px;
  border-radius: 2px !important;
  text-align: left;
  max-width: 100%;
}

.scs-admin-attachments__quick-text {
  font-size: 12.5px;
  font-weight: 560;
  overflow-wrap: anywhere;
}

.scs-admin-attachments__av {
  font-size: 11.5px;
  padding: 1px 6px;
}

.scs-admin-console .scs-admin-attachments__toggle {
  min-height: 34px;
  padding: 5px 9px;
  font-size: 12px;
}

.scs-admin-attachments__list {
  list-style: none !important;
  margin: 0 !important;
  padding: 0 !important;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.scs-admin-attachments__list.is-dropdown {
  margin-top: 2px !important;
}

.scs-admin-attachments__item {
  margin: 0 !important;
  padding: 10px 12px !important;
  border: 1px solid var(--scs-line);
  border-radius: 2px !important;
  background: var(--scs-bg-alt);
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.scs-admin-attachments__item::marker {
  content: '';
}

.scs-admin-attachments__info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 240px;
}

.scs-admin-attachments__name-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.scs-admin-attachments__filename {
  font-size: 13px;
  font-weight: 600;
  color: var(--scs-text-primary);
  overflow-wrap: anywhere;
}

.scs-admin-attachments__size {
  font-size: 12px;
  color: var(--scs-text-subtle);
}

.scs-admin-attachments__scan-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  font-size: 12px;
  color: var(--scs-text-secondary);
}

.scs-admin-attachments__ok {
  color: var(--scs-success-text);
  font-weight: 500;
}

.scs-admin-attachments__warn {
  color: var(--scs-warning-text);
  font-weight: 500;
}

.scs-admin-attachments__error {
  margin: 0 !important;
  padding: 6px 10px;
  border: 1px solid var(--scs-danger-border);
  border-radius: 2px !important;
  background: var(--scs-danger-bg);
  color: var(--scs-danger-text);
  font-size: 12.5px;
  line-height: 1.45;
}

@media (max-width: 760px) {
  .scs-admin-attachments__compact-wrap,
  .scs-admin-attachments__compact-row {
    align-items: stretch;
    justify-content: flex-start;
    width: 100%;
  }
}
</style>
