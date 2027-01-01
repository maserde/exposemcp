<script setup lang="ts">
import type { CallFilter } from '@exposemcp/console/data/source.ts';
import { db } from '@exposemcp/console/data/store.ts';
import type { Result } from '@exposemcp/console/data/types.ts';
import { plural } from '@exposemcp/console/lib/ui.ts';
import { useCalls } from '@exposemcp/console/lib/use-calls.ts';
import CallList from '@exposemcp/console/patterns/CallList.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseSelect from '@exposemcp/console/ui/BaseSelect.vue';
import SearchSelect from '@exposemcp/console/ui/SearchSelect.vue';
import { computed, reactive } from 'vue';

const DAY_MS = 86_400_000;
const PAGE_ROWS = 25;
const blank = { caller: 'all', mcp: 'all', result: 'all', since: 'all' };
const f = reactive({ ...blank });
const callers = computed(() => [
  { value: 'all', label: 'Every caller' },
  ...db.clients.map((c) => ({ value: c.id, label: c.name, hint: c.userEmail })),
  ...db.keys.map((k) => ({ value: k.id, label: k.name, hint: 'API key' })),
]);
const mcps = computed(() => [
  { value: 'all', label: 'Every MCP' },
  ...db.mcps.map((m) => ({ value: m.id, label: m.name })),
]);
const results = [
  { value: 'all', label: 'Every result' },
  { value: 'success', label: 'Success' },
  { value: 'failed', label: 'Failed' },
  { value: 'denied', label: 'Denied' },
  { value: 'cancelled', label: 'Cancelled' },
];
const since = [
  { value: '1', label: 'Last 24 hours' },
  { value: '7', label: 'Last 7 days' },
  { value: 'all', label: 'Everything kept' },
];
/** Returns the value of a filter, or nothing when it allows all. */
const chosen = (value: string): string | undefined => (value === 'all' ? undefined : value);
const filter = computed<CallFilter>(() => {
  const days = chosen(f.since);
  const next = { credentialId: chosen(f.caller), mcpId: chosen(f.mcp), result: chosen(f.result) as Result | undefined };
  return { ...next, from: days ? Date.now() - Number(days) * DAY_MS : undefined };
});
const calls = useCalls(() => filter.value, PAGE_ROWS);
const { rows, hasMore, loading, read } = calls;
const filtered = computed(() => JSON.stringify(f) !== JSON.stringify(blank));
</script>

<template>
  <PageHeader
    title="Activity"
    text="Who called which tool, and if it worked. The Hub keeps this list for 30 days, or as long as you set."
  />
  <div class="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
    <SearchSelect
      v-if="callers.length > 1"
      v-model="f.caller"
      label="Caller"
      search-label="Search callers"
      :options="callers"
    /><SearchSelect v-if="mcps.length > 1" v-model="f.mcp" label="MCP" search-label="Search MCPs" :options="mcps" />
    <BaseSelect v-model="f.result" label="Result" :options="results" /><BaseSelect
      v-model="f.since"
      label="Period"
      :options="since"
    />
  </div>
  <div class="mb-3 flex min-h-8 items-center gap-3">
    <p role="status" class="text-muted tabular-nums">
      {{ hasMore ? `The newest ${rows.length} calls` : plural(rows.length, 'call') }}
    </p>
    <button v-if="filtered" type="button" class="link min-h-8" @click="Object.assign(f, blank)">Clear filters</button>
  </div>
  <CallList :calls="calls">
    <EmptyState v-if="filtered" title="No calls match" text="Try a longer period, or clear the filters."
      ><BaseButton @click="Object.assign(f, blank)">Clear filters</BaseButton></EmptyState
    >
    <EmptyState v-else title="No calls yet" text="The first tool call of an app or API key appears here." />
  </CallList>
  <div v-if="hasMore" class="mt-4 text-center">
    <BaseButton :disabled="loading" @click="read(true)">Show {{ PAGE_ROWS }} more</BaseButton>
  </div>
</template>
