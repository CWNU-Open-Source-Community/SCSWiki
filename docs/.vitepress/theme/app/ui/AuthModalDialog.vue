<script setup lang="ts">
import { nextTick, onMounted, ref, useId, watch } from 'vue';
import { useSession } from '../composables/useSession';
import AuthLoginPanel from './AuthLoginPanel.vue';

const session = useSession();
const uid = useId();
const titleId = `scs-auth-dialog-title-${uid}`;

const dialogEl = ref<HTMLDialogElement | null>(null);
const panelRef = ref<InstanceType<typeof AuthLoginPanel> | null>(null);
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
    session.closeAuthModal();
  }
  pressedOutside = false;
}

function handleNativeClose(): void {
  if (dialogEl.value) {
    dialogEl.value.returnValue = '';
  }
  if (session.authModalOpen.value) {
    session.closeAuthModal();
  }
}

function handleDismiss(): void {
  session.closeAuthModal();
}

watch(
  () => session.authModalOpen.value,
  (isOpen) => {
    if (isOpen) {
      panelRef.value?.resetPanel();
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
  if (session.authModalOpen.value) {
    openNativeModal();
  }
});
</script>

<template>
  <dialog
    ref="dialogEl"
    class="scs-dialog scs-auth-dialog"
    v-bind="{ closedby: 'any' } as Record<string, string>"
    :aria-labelledby="titleId"
    @close="handleNativeClose"
    @pointerdown="handlePointerDown"
    @pointerup="handlePointerUp"
  >
    <div class="scs-auth-dialog__body">
      <AuthLoginPanel
        ref="panelRef"
        :title-id="titleId"
        heading-tag="h1"
        :return-to="session.authModalReturnTo.value"
        closable
        @close="handleDismiss"
        @authenticated="handleDismiss"
      />
    </div>
  </dialog>
</template>

<style>
dialog.scs-auth-dialog {
  max-width: min(440px, calc(100vw - 24px));
  width: 100%;
  border-radius: 12px;
}

.scs-auth-dialog__body {
  padding: 28px;
}

@media (max-width: 480px) {
  .scs-auth-dialog__body {
    padding: 22px 18px;
  }
}
</style>
