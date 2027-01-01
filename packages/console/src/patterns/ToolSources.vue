<script setup lang="ts">
import type { EffectiveTool } from '@exposemcp/console/data/store.ts';
import { mcpOf, seesAccess } from '@exposemcp/console/data/store.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import NoMatch from './NoMatch.vue';
import SearchBar from './SearchBar.vue';

const { list } = defineProps<{ list: EffectiveTool[]; unknown?: boolean }>();
const { text, found } = useFilter(
  () => list,
  (e) => `${mcpOf(e.tool.mcpId)?.name} ${e.tool.name} ${e.sources.join(' ')}`,
);
</script>

<template>
  <p v-if="unknown || !seesAccess()" class="text-muted">Your role cannot see all access.</p>
  <p v-else-if="!list.length" class="text-muted">No tools yet.</p>
  <template v-else>
    <SearchBar v-model="text" label="Search these tools" :found="found.length" :total="list.length" />
    <div class="max-h-96 overflow-y-auto rounded-xl border border-line">
      <NoMatch v-if="!found.length" v-model="text" />
      <ul v-else class="divide-y divide-line">
        <li
          v-for="e in found"
          :key="e.tool.id"
          class="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-2.5"
        >
          <span class="min-w-0"
            ><span class="text-muted">{{ mcpOf(e.tool.mcpId)?.name }} / </span
            ><code class="break-words">{{ e.tool.name }}</code></span
          >
          <span v-if="e.sources.length" class="text-sm text-muted">from {{ e.sources.join(' and ') }}</span>
        </li>
      </ul>
    </div>
  </template>
</template>
