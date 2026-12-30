<script setup lang="ts">
import { Search } from '@lucide/vue';

/* Search above a table or list. Stays hidden while there is nothing to search. */
defineProps<{ label: string; found: number; total: number }>();
const text = defineModel<string>({ required: true });
</script>

<template>
  <div v-if="total" class="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
    <div class="relative w-full sm:max-w-sm">
      <Search
        class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <!-- Enter must not send a form around this field. -->
      <input
        v-model="text"
        type="search"
        class="field pl-9"
        autocomplete="off"
        :aria-label="label"
        :placeholder="label"
        @keydown.enter.prevent
      >
    </div>
    <p role="status" class="text-sm text-muted tabular-nums">{{ text.trim() ? `${found} of ${total}` : '' }}</p>
  </div>
</template>
