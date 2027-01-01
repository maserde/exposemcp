<script setup lang="ts">
import { copy } from '@exposemcp/console/lib/ui.ts';
import { Copy } from '@lucide/vue';

defineProps<{ value: string; label: string }>();
</script>

<template>
  <div class="flex items-center gap-1 rounded-lg border border-line bg-side py-1 pr-1 pl-3">
    <code class="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere]">{{ value }}</code>
    <button
      type="button"
      class="grid size-11 shrink-0 place-items-center rounded-md hover:bg-hover md:size-9"
      :aria-label="`Copy ${label}`"
      @click="copy(value, `Copied ${label}`)"
    >
      <Copy class="size-4" aria-hidden="true" />
    </button>
  </div>
</template>
