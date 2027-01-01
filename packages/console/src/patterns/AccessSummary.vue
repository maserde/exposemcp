<script setup lang="ts">
import { type EffectiveTool, mcpOf, seesAccess, toolsOf } from '@exposemcp/console/data/store.ts';
import { computed } from 'vue';

const { list } = defineProps<{ list: EffectiveTool[]; unknown?: boolean }>();
const rows = computed(() => {
  const counts = new Map<string, number>();
  for (const e of list) {
    counts.set(e.tool.mcpId, (counts.get(e.tool.mcpId) ?? 0) + 1);
  }
  return [...counts].map(([id, n]) => `${mcpOf(id)?.name} (${n} of ${toolsOf(id).length})`);
});
</script>

<template
  ><span v-if="unknown || !seesAccess()" class="text-muted">Your role cannot see this</span
  ><span v-else :class="!rows.length && 'text-muted'">{{ rows.join(', ') || 'No access' }}</span></template
>
