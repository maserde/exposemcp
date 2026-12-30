<script setup lang="ts">
import { type EffectiveTool, mcpOf, toolsOf } from '@exposemcp/console/data/store.ts';
import { computed } from 'vue';

const { list } = defineProps<{ list: EffectiveTool[] }>();
const rows = computed(() => {
  const counts = new Map<string, number>();
  for (const e of list) {
    counts.set(e.tool.mcpId, (counts.get(e.tool.mcpId) ?? 0) + 1);
  }
  return [...counts].map(([id, n]) => `${mcpOf(id)?.name} (${n} of ${toolsOf(id).length})`);
});
</script>

<template
  ><span :class="!rows.length && 'text-muted'">{{ rows.join(', ') || 'No access' }}</span></template
>
