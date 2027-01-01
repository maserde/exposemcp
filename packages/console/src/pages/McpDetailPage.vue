<script setup lang="ts">
import { changes, source } from '@exposemcp/console/data/source.ts';
import { can, domain, holdersOf, hostnameTaken, relayOf, toolsOf, urlOf } from '@exposemcp/console/data/store.ts';
import type { Mcp } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { confirm, plural } from '@exposemcp/console/lib/ui.ts';
import { useCalls } from '@exposemcp/console/lib/use-calls.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import CallList from '@exposemcp/console/patterns/CallList.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import McpForm from '@exposemcp/console/patterns/McpForm.vue';
import {
  canForget,
  forget,
  lockReason,
  makePrivate,
  makePublic,
  seesCallers,
  uninstall,
} from '@exposemcp/console/patterns/mcp-actions.ts';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseSwitch from '@exposemcp/console/ui/BaseSwitch.vue';
import BaseTabs from '@exposemcp/console/ui/BaseTabs.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { ChevronLeft } from '@lucide/vue';
import { TabsContent } from 'reka-ui';
import { computed, ref, watch } from 'vue';

const { mcp } = defineProps<{ mcp: Mcp }>();
const tab = ref('tools');
const editing = ref(false);
const tools = computed(() => toolsOf(mcp.id));
const open = computed(() => tools.value.filter((t) => t.review !== 'reviewed'));
const holders = computed(() => holdersOf(mcp.id));
const { text: toolText, found: foundTools } = useFilter(
  () => tools.value,
  (t) => `${t.name} ${t.description} ${t.review}`,
);
const { text: holderText, found: foundHolders } = useFilter(
  () => holders.value,
  (h) => `${h.name} ${h.detail} ${h.kind}`,
);
const LATEST_CALLS = 15;
const calls = can('activity.read') ? useCalls(() => ({ mcpId: mcp.id }), LATEST_CALLS) : null;
const seesAllCallers = computed(seesCallers);
const canManage = computed(() => can('mcps.manage'));
const relay = computed(() => relayOf(mcp.relayId));
const locked = computed(() => lockReason(mcp));
const pairs = computed(() => (mcp.config?.kind === 'url' ? mcp.config.headers : (mcp.config?.env ?? [])));
const configProblem = ref('');
const readingConfig = ref(false);
/** Reads the configuration from the Relay. */
async function readConfig(): Promise<void> {
  configProblem.value = '';
  readingConfig.value = true;
  try {
    await source().readConfiguration(mcp);
  } catch (problem) {
    configProblem.value = problem instanceof Error ? problem.message : String(problem);
  } finally {
    readingConfig.value = false;
  }
}
watch(tab, (now) => {
  if (now === 'config') {
    void readConfig();
  }
});

/** Marks tools as reviewed. The Hub has no way back. */
const review = (ids: string[]): Promise<boolean> =>
  change(() => changes().reviewTools(ids), `${plural(ids.length, 'tool')} marked as reviewed`);
/** Stops recording inputs, or asks before it starts. */
function logInputs(on: boolean): void {
  if (!on) {
    void change(() => changes().updateMcp(mcp, { logInputs: false }), 'New inputs are not recorded');
    return;
  }
  confirm({
    title: `Record inputs of ${mcp.name}?`,
    body: 'Everything that people and apps send to its tools is kept with the activity. This can include private data or a typed password.',
    action: 'Record inputs',
    run: () => change(() => changes().updateMcp(mcp, { logInputs: true }), 'Inputs are recorded'),
  });
}
/* The console shows only the part before the domain. */
const savedHost = computed(() => mcp.hostname?.split('.')[0] ?? `mcp-${mcp.name}`);
const host = ref(savedHost.value);
/* An MCP keeps its domain, also when the Hub has another one now. */
const hostDomain = computed(() => mcp.hostname?.split('.').slice(1).join('.') ?? domain());
const hostError = ref('');
/** Checks and saves the public address. */
function saveHost(): void {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(host.value)) {
    hostError.value = 'Use lowercase letters, numbers and dashes.';
  } else if (hostnameTaken(`${host.value}.${hostDomain.value}`, mcp.id)) {
    hostError.value = 'Another MCP or group link uses this address.';
  } else {
    hostError.value = '';
    const hostname = `${host.value}.${hostDomain.value}`;
    const apply = (): Promise<boolean> => change(() => changes().updateMcp(mcp, { hostname }), 'Address saved');
    if (mcp.exposed) {
      confirm({
        title: 'Change the public address?',
        body: 'The old address stops working. Every app must connect again with the new one.',
        action: 'Change address',
        run: apply,
      });
    } else {
      void apply();
    }
  }
}
</script>

<template>
  <a href="#mcps" class="mb-3 -ml-1 inline-flex min-h-8 items-center gap-1 rounded pr-2 text-muted hover:text-fg"
    ><ChevronLeft class="size-4" aria-hidden="true" />MCPs</a
  >
  <header class="mb-5 flex flex-wrap items-start justify-between gap-4">
    <div class="min-w-0">
      <h1 class="text-[28px] leading-tight font-semibold tracking-tight break-words">{{ mcp.name }}</h1>
      <div class="mt-2 flex flex-wrap items-center gap-2">
        <StatusTag :state="mcp.uninstalled ? 'uninstalled' : mcp.exposed ? 'public' : 'private'" /><StatusTag
          :state="mcp.status"
        /><span v-if="relay" class="text-muted"
          >on
          <a href="#relays" class="inline-flex min-h-6 items-center rounded underline underline-offset-4">{{
            relay?.name
          }}</a></span
        >
      </div>
    </div>
    <template v-if="canManage">
      <BaseButton v-if="canForget(mcp)" variant="danger" @click="forget(mcp)">Forget MCP</BaseButton>
      <BaseButton v-if="mcp.exposed && !mcp.uninstalled" @click="makePrivate(mcp)">Make private</BaseButton>
      <BaseButton v-else-if="!mcp.uninstalled" variant="primary" @click="makePublic(mcp)">Make public</BaseButton>
    </template>
  </header>
  <CopyField v-if="mcp.exposed" class="mb-6" :value="urlOf(mcp)" label="address" />
  <NoteBox v-else-if="!mcp.uninstalled" class="mb-6"
    >Nobody can reach this MCP from the internet. Its access rules start to count when you make it public.</NoteBox
  >
  <NoteBox v-else class="mb-6"
    >The Relay no longer offers this MCP. The Hub still keeps its access rules, so nothing is lost if you add it
    again.</NoteBox
  >

  <BaseTabs
    v-model="tab"
    label="MCP details"
    :tabs="[
      { value: 'tools', label: 'Tools', count: tools.length },
      { value: 'access', label: 'Access', count: seesAllCallers ? holders.length : undefined },
      ...(calls ? [{ value: 'activity', label: 'Activity' }] : []),
      ...(can('mcps.configure') ? [{ value: 'config', label: 'Configuration' }] : []),
      ...(canManage || can('mcps.configure') ? [{ value: 'settings', label: 'Settings' }] : []),
    ]"
  >
    <TabsContent value="tools">
      <NoteBox v-if="open.length" tone="warn" class="mb-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="max-w-[62ch]">
            <strong>{{ plural(open.length, 'tool') }} to review.</strong> New tools stay blocked unless access includes
            future tools. Changed tools keep working. A review gives no access.
          </p>
          <BaseButton v-if="canManage" size="sm" @click="review(open.map((t) => t.id))"
            >Mark all as reviewed</BaseButton
          >
        </div>
      </NoteBox>
      <SearchBar v-model="toolText" label="Search tools" :found="foundTools.length" :total="tools.length" />
      <NoMatch v-if="tools.length && !foundTools.length" v-model="toolText" class="card" />
      <ul v-else class="card divide-y divide-line">
        <li v-for="t in foundTools" :key="t.id" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div class="min-w-0">
            <code class="font-medium break-words">{{ t.name }}</code>
            <p class="text-muted">{{ t.description }}</p>
          </div>
          <div class="flex items-center gap-2">
            <StatusTag :state="t.review" /><BaseButton
              v-if="canManage && t.review !== 'reviewed'"
              size="sm"
              :aria-label="`Mark ${t.name} as reviewed`"
              @click="review([t.id])"
              >Mark reviewed</BaseButton
            >
          </div>
        </li>
      </ul>
    </TabsContent>
    <TabsContent value="access">
      <NoteBox v-if="!seesAllCallers" class="mb-4">Your role cannot see everybody who has access.</NoteBox>
      <SearchBar
        v-model="holderText"
        label="Search people, apps and API keys"
        :found="foundHolders.length"
        :total="holders.length"
      />
      <div v-if="holders.length || seesAllCallers" class="card overflow-hidden">
        <EmptyState
          v-if="!holders.length"
          title="Nobody has access"
          text="Connect an app, add a person or create an API key to give access to this MCP."
          ><BaseButton href="#people">Go to People</BaseButton></EmptyState
        >
        <NoMatch v-else-if="!foundHolders.length" v-model="holderText" />
        <ul v-else class="divide-y divide-line">
          <li v-for="h in foundHolders" :key="h.key">
            <a
              :href="`#${h.page}`"
              class="flex flex-wrap items-center justify-between gap-x-4 px-4 py-3 -outline-offset-2 hover:bg-hover"
              ><span class="min-w-0"
                ><span class="font-medium">{{ h.name }}</span
                ><span class="block text-sm break-all text-muted">{{ h.kind }}, {{ h.detail }}</span></span
              ><span class="text-muted tabular-nums">{{ h.tools }} of {{ tools.length }} tools</span></a
            >
          </li>
        </ul>
      </div>
    </TabsContent>
    <TabsContent value="activity"
      ><CallList v-if="calls" :calls="calls"
        ><EmptyState title="No calls yet" text="Tool calls of this MCP appear here." /></CallList
      ></TabsContent
    >
    <TabsContent value="config">
      <NoteBox v-if="locked" class="mb-4"
        >{{ locked
        }}<template v-if="relay?.managementLevel === 'off'">
          Change mcp.json on that machine, or see <a href="#relays" class="link">how to allow it</a>.</template
        ></NoteBox
      >
      <div v-if="configProblem" role="alert" class="card flex flex-wrap items-center justify-between gap-3 p-5">
        <p class="text-bad">{{ configProblem }}</p>
        <BaseButton size="sm" @click="readConfig">Try again</BaseButton>
      </div>
      <p v-else-if="readingConfig && !mcp.config" role="status" class="card p-5 text-muted">
        Reading the configuration from the Relay…
      </p>
      <p v-else-if="!mcp.config" class="card p-5 text-muted">The Relay does not know how this MCP starts.</p>
      <div v-else class="card p-5">
        <dl class="grid gap-x-6 gap-y-3 sm:grid-cols-[150px_minmax(0,1fr)]">
          <dt class="text-muted">Kind</dt>
          <dd>
            {{
              mcp.config.kind === 'url'
                ? `Address, ${mcp.config.type === 'http' ? 'Streamable HTTP' : 'SSE'}`
                : 'Program'
            }}
          </dd>
          <template v-if="mcp.hidden"
            ><dt class="text-muted">Values</dt>
            <dd>Hidden, because this MCP was written on the Relay</dd></template
          >
          <template v-else-if="mcp.config.kind === 'url'"
            ><dt class="text-muted">Address</dt>
            <dd><code class="break-all">{{ mcp.config.url }}</code></dd></template
          >
          <template v-else
            ><dt class="text-muted">Command</dt>
            <dd><code class="break-all">{{ [mcp.config.command, ...mcp.config.args].join(' ') }}</code></dd></template
          >
          <dt class="text-muted">{{ mcp.config.kind === 'url' ? 'Headers' : 'Variables' }}</dt>
          <dd>
            <span v-if="!pairs.length">None</span
            ><code v-for="p in pairs" :key="p.name" class="block break-all">{{
              mcp.hidden ? p.name : `${p.name}: ${p.value}`
            }}</code>
          </dd>
        </dl>
        <BaseButton v-if="!locked" class="mt-5" @click="editing = true">Edit configuration</BaseButton>
      </div>
    </TabsContent>
    <TabsContent value="settings" class="grid gap-4">
      <form v-if="canManage" class="card p-5" novalidate @submit.prevent="saveHost">
        <FormField
          v-slot="{ id, invalid, described }"
          label="Public address"
          :hint="`Used when the MCP is public, before .${hostDomain}`"
          :error="hostError"
        >
          <div class="flex max-w-xl flex-wrap gap-2">
            <input
              :id="id"
              v-model="host"
              class="field min-w-0 flex-1 basis-48 font-mono"
              autocomplete="off"
              :aria-invalid="invalid"
              :aria-describedby="described"
            ><BaseButton type="submit" :disabled="host === savedHost">Save</BaseButton>
          </div>
        </FormField>
      </form>
      <div v-if="canManage" class="card p-5">
        <BaseSwitch
          label="Record inputs"
          hint="Keeps what callers send to the tools with the activity. Off by default. Results are never recorded."
          :model-value="mcp.logInputs"
          @update:model-value="logInputs"
        />
      </div>
      <div
        v-if="!mcp.uninstalled && can('mcps.configure')"
        class="card flex flex-wrap items-center justify-between gap-4 p-5"
      >
        <div class="min-w-0">
          <h2 class="font-medium">Uninstall</h2>
          <p class="max-w-[62ch] text-sm text-muted">
            {{ locked ?? 'Deletes it from mcp.json on the Relay. The record in the Hub stays until you forget it.' }}
          </p>
        </div>
        <BaseButton variant="danger" :disabled="Boolean(locked)" @click="uninstall(mcp)">Uninstall</BaseButton>
      </div>
    </TabsContent>
  </BaseTabs>
  <McpForm v-if="editing" v-model:open="editing" :mcp="mcp" @done="readConfig" />
</template>
