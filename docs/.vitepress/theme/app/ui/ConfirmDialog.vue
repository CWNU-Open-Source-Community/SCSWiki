<script setup lang="ts">
import { nextTick, onMounted, ref, useId, watch } from 'vue';
import AsyncButton from './AsyncButton.vue';

const open = defineModel<boolean>('open', { default: false });

const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    confirmText?: string;
    cancelText?: string;
    kind?: 'primary' | 'danger';
    pending?: boolean;
  }>(),
  {
    confirmText: '确认',
    cancelText: '取消',
    kind: 'primary',
    pending: false,
  },
);

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();

const uid = useId();
const titleId = `scs-confirm-title-${uid}`;
const descId = `scs-confirm-desc-${uid}`;
const dialogEl = ref<HTMLDialogElement | null>(null);
let pressedOutside = false;

function syncDialogState(shouldOpen: boolean): void {
  const el = dialogEl.value;
  if (!el) return;
  if (shouldOpen && !el.open) {
    if (typeof el.showModal === 'function') {
      el.showModal();
    } else {
      el.setAttribute('open', '');
    }
  } else if (!shouldOpen && el.open) {
    el.returnValue = '';
    if (typeof el.close === 'function') {
      el.close();
    } else {
      el.removeAttribute('open');
    }
  }
}

watch(
  open,
  (nextOpen) => {
    void nextTick(() => syncDialogState(nextOpen));
  },
  { flush: 'post' },
);

onMounted(() => {
  if (open.value) {
    syncDialogState(true);
  }
});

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
  pressedOutside = isPointerOutside(event);
}

function handlePointerUp(event: PointerEvent): void {
  if (!props.pending && pressedOutside && isPointerOutside(event)) {
    handleCancel();
  }
  pressedOutside = false;
}

function handleCancel(): void {
  if (props.pending) return;
  open.value = false;
  emit('cancel');
}

function handleNativeCancel(event: Event): void {
  if (props.pending) {
    event.preventDefault();
    return;
  }
  open.value = false;
  emit('cancel');
}

function handleNativeClose(): void {
  if (dialogEl.value) {
    dialogEl.value.returnValue = '';
  }
  if (open.value) {
    open.value = false;
    emit('cancel');
  }
}

function handleConfirm(): void {
  if (props.pending) return;
  emit('confirm');
}

defineExpose({
  openDialog: () => {
    open.value = true;
  },
  closeDialog: () => {
    handleCancel();
  },
});
</script>

<template>
  <dialog
    ref="dialogEl"
    class="scs-dialog scs-confirm-dialog"
    :aria-labelledby="titleId"
    :aria-describedby="description ? descId : undefined"
    @cancel="handleNativeCancel"
    @close="handleNativeClose"
    @pointerdown="handlePointerDown"
    @pointerup="handlePointerUp"
  >
    <div class="scs-dialog__inner">
      <div class="scs-dialog__head">
        <h1 :id="titleId" class="scs-dialog__title">{{ title }}</h1>
        <button
          type="button"
          class="scs-dialog__close"
          aria-label="关闭弹窗"
          :disabled="pending"
          @click="handleCancel"
        >
          ×
        </button>
      </div>

      <p v-if="description" :id="descId" class="scs-dialog__desc">
        {{ description }}
      </p>

      <slot />

      <div class="scs-dialog__actions">
        <button
          type="button"
          class="scs-btn scs-btn--secondary"
          :autofocus="kind === 'danger' ? true : undefined"
          :disabled="pending"
          @click="handleCancel"
        >
          {{ cancelText }}
        </button>
        <AsyncButton
          type="button"
          :kind="kind === 'danger' ? 'danger' : 'primary'"
          :pending="pending"
          @click="handleConfirm"
        >
          {{ confirmText }}
        </AsyncButton>
      </div>
    </div>
  </dialog>
</template>
