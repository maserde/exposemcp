<script setup lang="ts">
import { Check, Minus } from '@lucide/vue';
import { CheckboxIndicator, CheckboxRoot } from 'reka-ui';

const model = defineModel<boolean | 'indeterminate'>({ default: false });
defineProps<{ id?: string; label?: string }>();
</script>

<template>
  <CheckboxRoot
    :id="id"
    v-model="model"
    :aria-label="label"
    class="grid size-6 shrink-0 place-items-center rounded-md border border-control bg-raised data-[state=checked]:border-public data-[state=checked]:bg-public data-[state=indeterminate]:border-public data-[state=indeterminate]:bg-public"
  >
    <CheckboxIndicator class="text-bg"
      ><component
        :is="model === 'indeterminate' ? Minus : Check"
        class="size-4"
        stroke-width="3"
        aria-hidden="true"
      /></CheckboxIndicator
    >
  </CheckboxRoot>
</template>
