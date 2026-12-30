<script setup lang="ts">
import { db, now } from '@exposemcp/console/data/store.ts';
import { plural } from '@exposemcp/console/lib/ui.ts';
import ActivityTable from '@exposemcp/console/patterns/ActivityTable.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseSelect from '@exposemcp/console/ui/BaseSelect.vue';
import SearchSelect from '@exposemcp/console/ui/SearchSelect.vue';
import { computed, reactive, ref, watch } from 'vue';

const blank = { caller: 'all', mcp: 'all', result: 'all', since: '30' };
const f = reactive({ ...blank });
const PAGE_ROWS = 25;
const size = ref(PAGE_ROWS);
watch(f, () => (size.value = PAGE_ROWS));
/** Identifies a caller by credential name and person. */
const callerOf = (a: { credentialName: string; userEmail: string | null }): string =>
  `${a.credentialName}|${a.userEmail ?? ''}`;
const callers = computed(() => [
  { value: 'all', label: 'Every caller' },
  ...[...new Set(db.activity.map(callerOf))].map((value) => {
    const [name, email] = value.split('|');
    return { value, label: name!, hint: email || 'API key' };
  }),
]);
const mcps = computed(() => [
  { value: 'all', label: 'Every MCP' },
  ...[...new Set(db.activity.map((a) => a.mcp))].map((value) => ({ value, label: value })),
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
  { value: '30', label: 'Last 30 days' },
];
const rows = computed(() =>
  db.activity.filter(
    (a) =>
      (f.caller === 'all' || callerOf(a) === f.caller) &&
      (f.mcp === 'all' || a.mcp === f.mcp) &&
      (f.result === 'all' || a.result === f.result) &&
      a.time > now - Number(f.since) * 86_400_000,
  ),
);
const filtered = computed(() => JSON.stringify(f) !== JSON.stringify(blank));
</script>

<template>
  <PageHeader title="Activity" text="Who called which tool, and if it worked. The Hub keeps this list for 30 days." />
  <div class="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
    <SearchSelect v-model="f.caller" label="Caller" search-label="Search callers" :options="callers" /><SearchSelect
      v-model="f.mcp"
      label="MCP"
      search-label="Search MCPs"
      :options="mcps"
    />
    <BaseSelect v-model="f.result" label="Result" :options="results" /><BaseSelect
      v-model="f.since"
      label="Period"
      :options="since"
    />
  </div>
  <div class="mb-3 flex min-h-8 items-center gap-3">
    <p role="status" class="text-muted tabular-nums">{{ plural(rows.length, 'call') }}</p>
    <button v-if="filtered" type="button" class="link min-h-8" @click="Object.assign(f, blank)">Clear filters</button>
  </div>
  <div class="card overflow-hidden">
    <ActivityTable v-if="rows.length" :rows="rows.slice(0, size)" />
    <EmptyState v-else title="No calls match" text="Try a longer period, or clear the filters."
      ><BaseButton @click="Object.assign(f, blank)">Clear filters</BaseButton></EmptyState
    >
  </div>
  <div v-if="rows.length > size" class="mt-4 text-center">
    <BaseButton @click="size += PAGE_ROWS">Show {{ PAGE_ROWS }} more</BaseButton>
  </div>
</template>
