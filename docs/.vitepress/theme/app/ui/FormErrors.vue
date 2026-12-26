<script setup lang="ts">
import { computed, ref } from 'vue';

const props = withDefaults(
  defineProps<{
    errors: Record<string, string>;
    fieldLabels?: Record<string, string>;
    fieldIdPrefix?: string;
    title?: string;
  }>(),
  {
    fieldIdPrefix: '',
    title: '请检查并修正以下填写项：',
  },
);

const emit = defineEmits<{
  select: [fieldKey: string];
}>();

const rootEl = ref<HTMLDivElement | null>(null);

const entries = computed(() =>
  Object.entries(props.errors).filter(([, msg]) => Boolean(msg && msg.trim())),
);

function formatEntryText(fieldKey: string, message: string): string {
  if (fieldKey === '_form') {
    return message;
  }
  const label = props.fieldLabels?.[fieldKey];
  return label ? `${label}：${message}` : message;
}

function findTargetControl(fieldKey: string): HTMLElement | null {
  if (typeof document === 'undefined' || fieldKey === '_form') return null;

  const dashedKey = fieldKey.replace(/\./g, '-');
  const candidateIds = [
    props.fieldIdPrefix ? `${props.fieldIdPrefix}${fieldKey}` : '',
    props.fieldIdPrefix ? `${props.fieldIdPrefix}${dashedKey}` : '',
    fieldKey,
    dashedKey,
    `field-${fieldKey}`,
    `field-${dashedKey}`,
  ].filter(Boolean);

  for (const id of candidateIds) {
    const el = document.getElementById(id);
    if (el instanceof HTMLElement) {
      return el;
    }
  }

  const escapedKey =
    typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(fieldKey)
      : fieldKey.replace(/["\\]/g, '\\$&');
  const byNameOrData = document.querySelector<HTMLElement>(
    `[name="${escapedKey}"], [data-field="${escapedKey}"]`,
  );
  if (byNameOrData) {
    return byNameOrData;
  }

  // Fallback for nested path such as `files.0.title` -> try top-level `files`.
  const rootKey = fieldKey.split('.')[0];
  if (rootKey && rootKey !== fieldKey) {
    return findTargetControl(rootKey);
  }
  return null;
}

function handleSelect(fieldKey: string): void {
  emit('select', fieldKey);
  const target = findTargetControl(fieldKey);
  if (!target) return;

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  target.scrollIntoView({
    behavior: prefersReducedMotion ? 'auto' : 'smooth',
    block: 'center',
  });
  target.focus({ preventScroll: true });
}

function focus(): void {
  rootEl.value?.focus();
}

defineExpose({ focus });
</script>

<template>
  <div v-if="entries.length > 0" ref="rootEl" class="scs-form-errors" role="alert" tabindex="-1">
    <p class="scs-form-errors__title">{{ title }}</p>
    <ul class="scs-form-errors__list" role="list">
      <li v-for="[key, message] in entries" :key="key" class="scs-form-errors__item">
        <button type="button" class="scs-form-errors__link" @click="handleSelect(key)">
          {{ formatEntryText(key, message) }}
        </button>
      </li>
    </ul>
  </div>
</template>
