<script setup lang="ts">
import type { Calls } from '@exposemcp/console/lib/use-calls.ts';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import ActivityTable from './ActivityTable.vue';

/* A list of tool calls with its loading and error states. The slot is shown when there are no calls. */
defineProps<{ calls: Calls }>();
</script>

<template>
  <div class="card overflow-hidden" :aria-busy="calls.loading.value">
    <div v-if="calls.error.value" role="alert" class="flex flex-wrap items-center justify-between gap-3 px-4 py-5">
      <p class="text-bad">{{ calls.error.value }}</p>
      <BaseButton size="sm" @click="calls.read()">Try again</BaseButton>
    </div>
    <ActivityTable v-if="calls.rows.value.length" :rows="calls.rows.value" />
    <p v-else-if="calls.loading.value" role="status" class="px-4 py-5 text-muted">Loading calls…</p>
    <slot v-else-if="!calls.error.value" />
  </div>
</template>
