<script setup lang="ts">
import type { Activity } from '@exposemcp/console/data/types.ts';
import { ago, stamp } from '@exposemcp/console/lib/ui.ts';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { ref } from 'vue';

defineProps<{ rows: Activity[] }>();
const open = ref(false);
const row = ref<Activity>();
/** Opens the details of a call. */
const show = (a: Activity): void => {
  row.value = a;
  open.value = true;
};
/** Writes a duration. */
const time = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
</script>

<template>
  <table class="table">
    <thead>
      <tr>
        <th class="th">Tool</th>
        <th class="th">Called by</th>
        <th class="th">Result</th>
        <th class="th md:text-right">Duration</th>
        <th class="th md:text-right">Time</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="a in rows" :key="a.id" class="hover:bg-hover">
        <td class="td">
          <button
            type="button"
            class="min-h-6 rounded text-left hover:underline"
            :aria-label="`Details of ${a.tool}`"
            @click="show(a)"
          >
            <span class="text-muted">{{ a.mcp }} / </span><code class="break-all">{{ a.tool }}</code>
          </button>
        </td>
        <td class="td" data-l="Called by">
          <span class="min-w-0"
            ><span class="block">{{ a.credentialName }}</span
            ><span class="block text-sm break-all text-muted">{{ a.userEmail ?? 'API key' }}</span></span
          >
        </td>
        <td class="td" data-l="Result"><StatusTag :state="a.result" /></td>
        <td class="td whitespace-nowrap tabular-nums md:text-right" data-l="Duration">{{ time(a.durationMs) }}</td>
        <td class="td whitespace-nowrap tabular-nums md:text-right" data-l="Time" :title="stamp(a.time)">
          {{ ago(a.time) }}
        </td>
      </tr>
    </tbody>
  </table>
  <BaseDialog
    v-if="row"
    v-model:open="open"
    sheet
    :title="`${row.mcp} / ${row.tool}`"
    description="Inputs and results are never part of this list."
  >
    <dl class="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-3">
      <dt class="text-muted">Result</dt>
      <dd><StatusTag :state="row.result" /></dd>
      <template v-if="row.code"
        ><dt class="text-muted">Error code</dt>
        <dd><code>{{ row.code }}</code></dd></template
      >
      <template v-if="row.mcpToolGroup"
        ><dt class="text-muted">Group link</dt>
        <dd>{{ row.mcpToolGroup }}</dd></template
      >
      <dt class="text-muted">Time</dt>
      <dd>{{ stamp(row.time) }}</dd>
      <dt class="text-muted">Duration</dt>
      <dd>{{ time(row.durationMs) }}</dd>
      <dt class="text-muted">{{ row.credentialType === 'api_key' ? 'API key' : 'App' }}</dt>
      <dd>{{ row.credentialName }}</dd>
      <template v-if="row.userEmail"
        ><dt class="text-muted">Person</dt>
        <dd class="break-all">{{ row.userEmail }}</dd></template
      >
    </dl>
    <h3 class="mt-7 mb-1 font-semibold">Find it in the logs</h3>
    <p class="mb-3 text-muted">The same request ID is in the logs of the Hub and the Relay.</p>
    <div class="grid gap-2">
      <CopyField :value="row.requestId" label="request ID" /><CopyField
        :value="`hub logs --request ${row.requestId}`"
        label="Hub command"
      /><CopyField :value="`npx @exposemcp/relay logs --request ${row.requestId}`" label="Relay command" />
    </div>
  </BaseDialog>
</template>
