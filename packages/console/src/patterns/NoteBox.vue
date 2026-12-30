<script setup lang="ts">
import { Info, TriangleAlert } from '@lucide/vue';

defineProps<{ tone?: 'info' | 'warn' | 'bad' }>();
</script>

<template>
  <div
    class="flex gap-3 rounded-xl px-4 py-3"
    :class="tone === 'warn' ? 'bg-warn-bg' : tone === 'bad' ? 'bg-bad-bg' : 'bg-side'"
  >
    <component
      :is="tone && tone !== 'info' ? TriangleAlert : Info"
      class="mt-0.5 size-5 shrink-0"
      :class="tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : 'text-muted'"
      aria-hidden="true"
    />
    <div class="min-w-0 flex-1"><slot /></div>
  </div>
</template>
