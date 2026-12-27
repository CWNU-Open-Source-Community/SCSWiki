<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    pending?: boolean;
    cooldown?: number;
    kind?: 'primary' | 'secondary' | 'danger' | 'success';
    type?: 'button' | 'submit';
    disabled?: boolean;
  }>(),
  {
    pending: false,
    cooldown: 0,
    kind: 'primary',
    type: 'button',
    disabled: false,
  },
);

const remaining = ref(0);
let timer: ReturnType<typeof setInterval> | null = null;

function clearCountdown(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

function startCountdown(seconds: number): void {
  clearCountdown();
  const normalized = Math.max(0, Math.ceil(seconds));
  remaining.value = normalized;
  if (normalized <= 0 || typeof window === 'undefined') {
    return;
  }
  timer = setInterval(() => {
    if (remaining.value <= 1) {
      remaining.value = 0;
      clearCountdown();
    } else {
      remaining.value -= 1;
    }
  }, 1_000);
}

watch(
  () => props.cooldown,
  (nextCooldown) => {
    if (typeof nextCooldown === 'number' && nextCooldown > 0) {
      startCountdown(nextCooldown);
    } else if (!nextCooldown) {
      clearCountdown();
      remaining.value = 0;
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  clearCountdown();
});

const isDisabled = computed(() => props.disabled || props.pending || remaining.value > 0);

defineExpose({
  startCountdown,
  remaining,
});
</script>

<template>
  <button
    :type="type"
    class="scs-btn"
    :class="[`scs-btn--${kind}`, { 'is-pending': pending }]"
    :disabled="isDisabled"
    :aria-busy="pending ? 'true' : undefined"
  >
    <span v-if="pending" class="scs-btn__spinner" aria-hidden="true" />
    <span v-if="remaining > 0" class="scs-tabular">请 {{ remaining }} 秒后再试</span>
    <slot v-else />
  </button>
</template>
