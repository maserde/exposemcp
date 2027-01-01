<script setup lang="ts">
import { brokenAddresses, can, db, expiresSoon, hub, mcpOf, unreviewedTools } from '@exposemcp/console/data/store.ts';
import { ago, plural } from '@exposemcp/console/lib/ui.ts';
import { useCalls } from '@exposemcp/console/lib/use-calls.ts';
import CallList from '@exposemcp/console/patterns/CallList.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { ChevronRight } from '@lucide/vue';
import { computed } from 'vue';

const LATEST_CALLS = 5;
const calls = can('activity.read') ? useCalls(() => ({}), LATEST_CALLS) : null;
const publicCount = computed(() => db.mcps.filter((m) => m.exposed).length);
const callers = computed(() =>
  [
    {
      to: 'apps',
      action: 'clients.read',
      n: db.clients.filter((c) => c.status === 'active').length,
      label: 'connected apps',
    },
    { to: 'people', action: 'users.read', n: db.users.length, label: 'people' },
    {
      to: 'api-keys',
      action: 'api_keys.read',
      n: db.keys.filter((k) => k.status === 'active').length,
      label: 'active API keys',
    },
  ].filter((c) => can(c.action)),
);
const todo = computed(() => {
  const list: { to: string; title: string; text: string }[] = [];
  for (const r of db.relays.filter((x) => x.status === 'offline' && x.pairedAt)) {
    list.push({
      to: 'relays',
      title: `Relay ${r.name} is offline`,
      text: `${plural(db.mcps.filter((m) => m.relayId === r.id).length, 'MCP')} cannot be used`,
    });
  }
  for (const id of new Set(unreviewedTools.value.map((t) => t.mcpId))) {
    const tools = unreviewedTools.value.filter((t) => t.mcpId === id);
    list.push({
      to: `mcp-${id}`,
      title: `${plural(tools.length, 'tool')} to review in ${mcpOf(id)?.name}`,
      text: tools.map((t) => `${t.name} (${t.review})`).join(', '),
    });
  }
  for (const a of brokenAddresses.value) {
    list.push({ to: 'hub-settings', title: 'A public address needs a check', text: a.name });
  }
  for (const k of db.keys.filter((x) => expiresSoon(x))) {
    list.push({
      to: 'api-keys',
      title: `API key ${k.name} expires soon`,
      text: `It stops working ${ago(k.expiresAt!)}`,
    });
  }
  return list;
});
</script>

<template>
  <PageHeader title="Overview" />

  <section aria-labelledby="todo" class="mb-10">
    <h2 id="todo" class="mb-3 text-xl font-semibold">Needs your attention</h2>
    <p v-if="!todo.length" class="card px-4 py-5">
      {{ hub.actions ? 'Nothing that your role can see is waiting.' : 'Nothing is waiting.' }}
    </p>
    <ul v-else class="card grid gap-px overflow-hidden bg-line lg:grid-cols-2">
      <li v-for="t in todo" :key="t.title + t.text" class="bg-raised lg:last:odd:col-span-2">
        <a :href="`#${t.to}`" class="flex h-full items-center gap-4 px-4 py-3 -outline-offset-2 hover:bg-hover"
          ><span class="min-w-0 flex-1"
            ><span class="block font-medium">{{ t.title }}</span
            ><span class="block text-sm break-words text-muted">{{ t.text }}</span></span
          ><ChevronRight class="size-5 shrink-0 text-muted" aria-hidden="true" /></a
        >
      </li>
    </ul>
  </section>

  <section v-if="can('relays.read') && can('mcps.read')" aria-labelledby="map" class="mb-10">
    <h2 id="map" class="mb-1 text-xl font-semibold">{{ publicCount }} of {{ db.mcps.length }} MCPs are public</h2>
    <p class="mb-5 text-muted">Who can call, through the Hub, to the machines that run your MCPs.</p>
    <div class="grid gap-3 lg:grid-cols-[190px_40px_150px_40px_minmax(0,1fr)] lg:gap-0">
      <ul class="grid gap-3 sm:grid-cols-3 lg:grid-cols-1 lg:content-start">
        <li v-for="(c, i) in callers" :key="c.to" class="relative">
          <a :href="`#${c.to}`" class="card flex h-14 items-center gap-2.5 px-4 hover:bg-hover"
            ><span class="text-xl font-semibold tabular-nums">{{ c.n }}</span
            ><span class="text-muted">{{ c.label }}</span></a
          >
          <span class="absolute top-7 left-full hidden h-px w-5 bg-control lg:block" aria-hidden="true" />
          <span
            v-if="i < callers.length - 1"
            class="absolute top-7 left-[calc(100%+20px)] hidden h-[calc(100%+12px)] w-px bg-control lg:block"
            aria-hidden="true"
          />
        </li>
      </ul>
      <div class="hidden lg:block" aria-hidden="true"><div class="mt-7 ml-5 h-px bg-control" /></div>
      <div class="flex h-14 items-center justify-center rounded-xl bg-solid font-semibold text-solid-fg">Hub</div>
      <div class="hidden lg:block" aria-hidden="true"><div class="mt-7 mr-5 h-px bg-control" /></div>
      <ul class="grid gap-3">
        <li v-for="(r, i) in db.relays" :key="r.id" class="relative">
          <span
            class="absolute top-7 right-full hidden w-5 border-t lg:block"
            :class="r.status === 'online' ? 'border-control' : 'border-dashed border-bad'"
            aria-hidden="true"
          />
          <span
            v-if="i < db.relays.length - 1"
            class="absolute top-7 right-[calc(100%+19px)] hidden h-[calc(100%+12px)] w-px bg-control lg:block"
            aria-hidden="true"
          />
          <div class="card overflow-hidden">
            <div class="flex h-14 items-center justify-between gap-3 px-4">
              <a href="#relays" class="truncate rounded py-1 font-semibold hover:underline">{{ r.name }}</a><StatusTag
                :state="r.status"
              />
            </div>
            <ul class="border-t border-line">
              <li v-for="m in db.mcps.filter((x) => x.relayId === r.id)" :key="m.id">
                <a
                  :href="`#mcp-${m.id}`"
                  class="flex min-h-11 items-center justify-between gap-3 px-4 -outline-offset-2 hover:bg-hover"
                  ><span class="min-w-0 truncate">{{ m.name }}</span><StatusTag
                    :state="m.uninstalled ? 'uninstalled' : m.exposed ? 'public' : 'private'"
                  /></a
                >
              </li>
              <li v-if="!db.mcps.some((x) => x.relayId === r.id)" class="px-4 py-3 text-muted">No MCPs yet</li>
            </ul>
          </div>
        </li>
      </ul>
    </div>
  </section>

  <section v-if="calls" aria-labelledby="recent">
    <div class="mb-3 flex items-baseline justify-between gap-4">
      <h2 id="recent" class="text-xl font-semibold">Latest tool calls</h2>
      <a href="#activity" class="link py-1">See all activity</a>
    </div>
    <CallList :calls="calls"><p class="px-4 py-5 text-muted">No calls yet.</p></CallList>
  </section>
</template>
