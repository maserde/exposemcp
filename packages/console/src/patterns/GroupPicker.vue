<script setup lang="ts">
import { db, toolsOf } from '@exposemcp/console/data/store.ts';
import { computed } from 'vue';
import CheckList from './CheckList.vue';

const ids = defineModel<string[]>({ required: true });
/** Names what a group may use. */
const summary = (g: (typeof db.groups)[number]): string =>
  g.access
    .map((a) => `${db.mcps.find((m) => m.id === a.mcpId)?.name} (${a.toolIds.length} of ${toolsOf(a.mcpId).length})`)
    .join(', ') || 'No access yet';
const items = computed(() => db.groups.map((g) => ({ id: g.id, label: g.name, hint: summary(g) })));
</script>

<template>
  <p v-if="!db.groups.length" class="text-muted">There are no groups yet.</p>
  <CheckList v-else v-model="ids" :items="items" label="Search groups" />
</template>
