<script setup lang="ts">
import { useId } from 'vue';

defineProps<{ label: string; hint?: string; error?: string }>();
const id = useId();
</script>

<template>
  <div>
    <label :for="id" class="mb-1.5 block font-medium">{{ label }}</label>
    <slot :id="id" :invalid="Boolean(error)" :described="error || hint ? `${id}-note` : undefined" />
    <p v-if="error || hint" :id="`${id}-note`" class="mt-1.5 text-sm" :class="error ? 'text-bad' : 'text-muted'">
      {{ error || hint }}
    </p>
  </div>
</template>
