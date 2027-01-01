<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from 'reka-ui';
import { useId } from 'vue';

/* Controlled: the parent decides, so a change can wait for a confirmation. */
defineProps<{ modelValue: boolean; label: string; hint?: string; disabled?: boolean }>();
defineEmits<{ 'update:modelValue': [value: boolean] }>();
const id = useId();
</script>

<template>
  <div class="flex items-start justify-between gap-6">
    <div class="min-w-0">
      <label :for="id" class="font-medium">{{ label }}</label>
      <p v-if="hint" :id="`${id}-hint`" class="mt-0.5 max-w-[65ch] text-sm text-muted">{{ hint }}</p>
    </div>
    <SwitchRoot
      :id="id"
      :model-value="modelValue"
      :disabled="disabled"
      :aria-describedby="hint ? `${id}-hint` : undefined"
      class="relative mt-0.5 h-7 w-12 shrink-0 rounded-full border border-control bg-hover transition-colors disabled:opacity-50 data-[state=checked]:border-public data-[state=checked]:bg-public"
      @update:model-value="$emit('update:modelValue', $event)"
    >
      <SwitchThumb
        class="block size-5 translate-x-[3px] rounded-full bg-control transition-transform data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-bg"
      />
    </SwitchRoot>
  </div>
</template>
