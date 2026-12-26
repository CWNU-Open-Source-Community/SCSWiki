<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  id: string;
  label: string;
  required?: boolean;
  help?: string;
  error?: string;
}>();

defineSlots<{
  default(props: { id: string; describedBy: string | undefined; invalid: boolean }): unknown;
}>();

const helpId = computed(() => `${props.id}-help`);
const errorId = computed(() => `${props.id}-error`);
const invalid = computed(() => Boolean(props.error));
const describedBy = computed<string | undefined>(() => {
  const ids: string[] = [];
  if (props.help) ids.push(helpId.value);
  if (props.error) ids.push(errorId.value);
  return ids.length > 0 ? ids.join(' ') : undefined;
});
</script>

<template>
  <div class="scs-field-row" :class="{ 'is-invalid': invalid }">
    <label class="scs-field-row__label" :for="id">
      <span>{{ label }}</span>
      <span v-if="required" class="scs-field-row__req" aria-hidden="true">*</span>
    </label>
    <p v-if="help" :id="helpId" class="scs-field-row__help">
      {{ help }}
    </p>
    <div class="scs-field-row__control">
      <slot :id="id" :described-by="describedBy" :invalid="invalid" />
    </div>
    <p v-if="error" :id="errorId" class="scs-field-row__error">
      <span class="scs-field-row__error-icon" aria-hidden="true">!</span>
      <span>{{ error }}</span>
    </p>
  </div>
</template>
