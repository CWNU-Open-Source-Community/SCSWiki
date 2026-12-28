<script setup lang="ts">
import { nextTick, onMounted, ref, useId, watch } from 'vue';
import { withBase } from 'vitepress';
import {
  getMobileAppModalQr,
  MOBILE_APP_ARM64_APK_URL,
  MOBILE_APP_ARM64_FILENAME,
  MOBILE_APP_ARM64_SIZE_LABEL,
  MOBILE_APP_NAV_HREF,
  MOBILE_APP_UNIVERSAL_SIZE_LABEL,
  MOBILE_APP_VERSION,
} from './mobile-app';

defineProps<{ dialogId: string }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ jumpToSection: [] }>();

const uid = useId();
const titleId = `scs-app-qr-title-${uid}`;
const dialogEl = ref<HTMLDialogElement | null>(null);
const qr = getMobileAppModalQr();

let pressedOutside = false;
const supportsClosedBy =
  typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

function openNativeModal(): void {
  const el = dialogEl.value;
  if (!el || el.open) return;
  if (typeof el.showModal === 'function') {
    el.showModal();
  } else {
    el.setAttribute('open', '');
  }
}

function closeNativeModal(): void {
  const el = dialogEl.value;
  if (!el || !el.open) return;
  el.returnValue = '';
  if (typeof el.close === 'function') {
    el.close();
  } else {
    el.removeAttribute('open');
  }
}

function isPointerOutside(event: PointerEvent): boolean {
  const el = dialogEl.value;
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

function handlePointerDown(event: PointerEvent): void {
  if (supportsClosedBy) return;
  pressedOutside = isPointerOutside(event);
}

function handlePointerUp(event: PointerEvent): void {
  if (!supportsClosedBy && pressedOutside && isPointerOutside(event)) {
    open.value = false;
  }
  pressedOutside = false;
}

function handleNativeClose(): void {
  if (dialogEl.value) {
    dialogEl.value.returnValue = '';
  }
  if (open.value) {
    open.value = false;
  }
}

function closeDialog(): void {
  open.value = false;
}

function handleFallbackClick(event: MouseEvent): void {
  event.preventDefault();
  open.value = false;
  emit('jumpToSection');
}

watch(
  open,
  (isOpen) => {
    if (isOpen) {
      void nextTick(() => {
        openNativeModal();
      });
    } else {
      closeNativeModal();
    }
  },
  { flush: 'post' },
);

onMounted(() => {
  if (open.value) {
    openNativeModal();
  }
});
</script>

<template>
  <dialog
    :id="dialogId"
    ref="dialogEl"
    class="scs-dialog scs-app-qr-dialog"
    v-bind="{ closedby: 'any' } as Record<string, string>"
    :aria-labelledby="titleId"
    @close="handleNativeClose"
    @pointerdown="handlePointerDown"
    @pointerup="handlePointerUp"
  >
    <div class="scs-app-qr-dialog__body">
      <div class="scs-app-qr-dialog__head">
        <h2 :id="titleId" class="scs-app-qr-dialog__title">扫码安装 SCSWiki 手机版</h2>
        <button
          type="button"
          class="scs-app-qr-dialog__close"
          aria-label="关闭扫码安装弹窗"
          autofocus
          @click="closeDialog"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <div class="scs-app-qr-dialog__code">
        <svg
          class="scs-app-qr-dialog__svg"
          :viewBox="qr.viewBox"
          shape-rendering="crispEdges"
          role="img"
          aria-label="SCSWiki 手机版 Android APK 直连下载二维码"
        >
          <rect :width="qr.viewBoxSize" :height="qr.viewBoxSize" rx="2" class="scs-qr-plate" />
          <path :d="qr.pathD" class="scs-qr-ink" />
        </svg>
      </div>

      <div class="scs-app-qr-dialog__copy">
        <p class="scs-app-qr-dialog__lead">手机浏览器或相机扫码直连下载</p>
        <p class="scs-app-qr-dialog__meta">
          {{ MOBILE_APP_VERSION }} · 推荐安装包 {{ MOBILE_APP_ARM64_SIZE_LABEL }} · 云服务器直连
        </p>
      </div>

      <div class="scs-app-qr-dialog__actions">
        <a
          class="scs-app-qr-dialog__primary"
          :href="MOBILE_APP_ARM64_APK_URL"
          :download="MOBILE_APP_ARM64_FILENAME"
        >
          <svg
            viewBox="0 0 24 24"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 4v10.5m0 0-4-4m4 4 4-4M5 19h14" />
          </svg>
          <span>直接下载 APK ({{ MOBILE_APP_ARM64_SIZE_LABEL }})</span>
        </a>
        <a
          class="scs-app-qr-dialog__fallback"
          :href="withBase(MOBILE_APP_NAV_HREF)"
          @click="handleFallbackClick"
        >
          查看功能介绍与全架构兼容包（{{ MOBILE_APP_UNIVERSAL_SIZE_LABEL }}）
        </a>
      </div>
    </div>
  </dialog>
</template>
