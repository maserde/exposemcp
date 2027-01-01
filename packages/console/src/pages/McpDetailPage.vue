<script setup lang="ts">
import {
  DOMAIN,
  db,
  holdersOf,
  hostnameTaken,
  relayOf,
  setExposed,
  toolsOf,
  urlOf,
} from '@exposemcp/console/data/store.ts';
import type { Mcp } from '@exposemcp/console/data/types.ts';
import { confirm, plural, toast } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import ActivityTable from '@exposemcp/console/patterns/ActivityTable.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import McpForm from '@exposemcp/console/patterns/McpForm.vue';
import { forget, lockReason, makePrivate, makePublic, uninstall } from '@exposemcp/console/patterns/mcp-actions.ts';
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
import { computed, ref } from 'vue';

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
const calls = computed(() => db.activity.filter((a) => a.mcpId === mcp.id));
const relay = computed(() => relayOf(mcp.relayId));
const locked = computed(() => lockReason(mcp));
const pairs = computed(() => (mcp.config.kind === 'url' ? mcp.config.headers : mcp.config.env));

/** Marks tools as reviewed and offers undo. */
function review(ids: string[]): void {
  const before = tools.value.filter((t) => ids.includes(t.id)).map((t) => [t, t.review] as const);
  for (const [t] of before) {
    t.review = 'reviewed';
  }
  toast(`${plural(ids.length, 'tool')} marked as reviewed`, {
    undo: () => {
      for (const [t, r] of before) {
        t.review = r;
      }
    },
  });
}
/** Stops recording inputs, or asks before it starts. */
function logInputs(on: boolean): void {
  if (!on) {
    mcp.logInputs = false;
    toast('New inputs are not recorded');
    return;
  }
  confirm({
    title: `Record inputs of ${mcp.name}?`,
    body: 'Everything that people and apps send to its tools is kept for 30 days. This can include private data or a typed password.',
    action: 'Record inputs',
    run: () => {
      mcp.logInputs = true;
      toast('Inputs are recorded');
    },
  });
}
const host = ref(mcp.hostname);
const hostError = ref('');
/** Checks and saves the public address. */
function saveHost(): void {
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(host.value)) {
    hostError.value = 'Use lowercase letters, numbers and dashes.';
  } else if (hostnameTaken(host.value, mcp.id)) {
    hostError.value = 'Another MCP or group link uses this address.';
  } else {
    hostError.value = '';
    const apply = (): void => {
      mcp.hostname = host.value;
      if (mcp.exposed) {
        setExposed(mcp, true);
      }
      toast('Address saved');
    };
    if (mcp.exposed) {
      confirm({
        title: 'Change the public address?',
        body: 'The old address stops working. Every app must connect again with the new one.',
        action: 'Change address',
        run: apply,
      });
    } else {
      apply();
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
        /><span class="text-muted"
          >on
          <a href="#relays" class="inline-flex min-h-6 items-center rounded underline underline-offset-4">{{
            relay?.name
          }}</a></span
        >
      </div>
    </div>
    <BaseButton v-if="mcp.uninstalled" variant="danger" @click="forget(mcp)">Forget MCP</BaseButton>
    <BaseButton v-else-if="mcp.exposed" @click="makePrivate(mcp)">Make private</BaseButton>
    <BaseButton v-else variant="primary" @click="makePublic(mcp)">Make public</BaseButton>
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
      { value: 'access', label: 'Access', count: holders.length },
      { value: 'activity', label: 'Activity' },
      { value: 'config', label: 'Configuration' },
      { value: 'settings', label: 'Settings' },
    ]"
  >
    <TabsContent value="tools">
      <NoteBox v-if="open.length" tone="warn" class="mb-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="max-w-[62ch]">
            <strong>{{ plural(open.length, 'tool') }} to review.</strong> New tools stay blocked unless access includes
            future tools. Changed tools keep working. A review gives no access.
          </p>
          <BaseButton size="sm" @click="review(open.map((t) => t.id))">Mark all as reviewed</BaseButton>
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
              v-if="t.review !== 'reviewed'"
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
      <SearchBar
        v-model="holderText"
        label="Search people, apps and API keys"
        :found="foundHolders.length"
        :total="holders.length"
      />
      <div class="card overflow-hidden">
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
      ><div class="card overflow-hidden">
        <ActivityTable v-if="calls.length" :rows="calls.slice(0, 15)" /><EmptyState
          v-else
          title="No calls yet"
          text="Tool calls of the last 30 days appear here."
        />
      </div></TabsContent
    >
    <TabsContent value="config">
      <NoteBox v-if="locked" class="mb-4"
        >{{ locked
        }}<template v-if="relay?.managementLevel === 'off'">
          Change mcp.json on that machine, or see <a href="#relays" class="link">how to allow it</a>.</template
        ></NoteBox
      >
      <div class="card p-5">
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
      <form class="card p-5" novalidate @submit.prevent="saveHost">
        <FormField
          v-slot="{ id, invalid, described }"
          label="Public address"
          :hint="`Used when the MCP is public, before .${DOMAIN}`"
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
            ><BaseButton type="submit" :disabled="host === mcp.hostname">Save</BaseButton>
          </div>
        </FormField>
      </form>
      <div class="card p-5">
        <BaseSwitch
          label="Record inputs"
          hint="Keeps what callers send to the tools for 30 days. Off by default. Results are never recorded."
          :model-value="mcp.logInputs"
          @update:model-value="logInputs"
        />
      </div>
      <div v-if="!mcp.uninstalled" class="card flex flex-wrap items-center justify-between gap-4 p-5">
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
  <McpForm v-if="editing" v-model:open="editing" :mcp="mcp" />
</template>
