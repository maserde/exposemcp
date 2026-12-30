<script setup lang="ts">
import { db } from '@exposemcp/console/data/store.ts';
import { Search } from '@lucide/vue';
import {
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  ListboxContent,
  ListboxFilter,
  ListboxItem,
  ListboxRoot,
} from 'reka-ui';
import { computed, nextTick, ref, watch } from 'vue';

const open = defineModel<boolean>('open', { default: false });
const text = ref('');
watch(open, () => (text.value = ''));
const all = computed(() => [
  ...[
    ['overview', 'Overview'],
    ['mcps', 'MCPs'],
    ['relays', 'Relays'],
    ['apps', 'Apps'],
    ['people', 'People'],
    ['groups', 'MCP tool groups'],
    ['api-keys', 'API keys'],
    ['activity', 'Activity'],
    ['hub-settings', 'Settings'],
  ].map(([to, label]) => ({ key: to!, to: to!, label: label!, kind: 'Page' })),
  ...db.mcps.map((m) => ({ key: m.id, to: `mcp-${m.name}`, label: m.name, kind: 'MCP' })),
  ...db.tools.map((t) => ({
    key: t.id,
    to: `mcp-${db.mcps.find((m) => m.id === t.mcpId)?.name}`,
    label: t.name,
    kind: `Tool of ${db.mcps.find((m) => m.id === t.mcpId)?.name}`,
  })),
  ...db.users.map((u) => ({ key: u.id, to: 'people', label: u.name ?? u.email, kind: 'Person' })),
  ...db.keys.map((k) => ({ key: k.id, to: 'api-keys', label: k.name, kind: 'API key' })),
]);
const found = computed(() => {
  const q = text.value.trim().toLowerCase();
  return (q ? all.value.filter((i) => `${i.label} ${i.kind}`.toLowerCase().includes(q)) : all.value).slice(
    0,
    q ? 12 : 15,
  );
});
/** Opens a view and closes the search. */
function go(to: string): void {
  location.hash = to;
  open.value = false;
}
/* Fast typing can press Enter before the first result is highlighted. */
async function openFirst(): Promise<void> {
  await nextTick();
  const first = found.value[0];
  if (open.value && first) {
    go(first.to);
  }
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="anim-fade fixed inset-0 z-40 bg-black/45" />
      <DialogContent
        class="anim-pop fixed inset-x-3 top-[10dvh] z-50 mx-auto max-w-xl overflow-hidden rounded-2xl border border-line bg-raised shadow-2xl outline-none"
        :aria-describedby="undefined"
      >
        <DialogTitle class="sr-only">Search the console</DialogTitle>
        <ListboxRoot>
          <div class="flex items-center gap-3 border-b border-line px-4">
            <Search class="size-5 text-muted" aria-hidden="true" />
            <ListboxFilter
              v-model="text"
              auto-focus
              @keydown.enter="openFirst"
              aria-label="Search pages, MCPs, tools and people"
              placeholder="Search pages, MCPs, tools, people"
              class="h-14 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted"
            />
          </div>
          <ListboxContent class="max-h-[60dvh] overflow-y-auto p-2">
            <ListboxItem
              v-for="i in found"
              :key="i.key"
              :value="i.key"
              class="flex min-h-11 items-center justify-between gap-4 rounded-lg px-3 outline-none data-highlighted:bg-hover"
              @select="go(i.to)"
            >
              <span class="min-w-0 truncate font-medium">{{ i.label }}</span
              ><span class="shrink-0 text-sm text-muted">{{ i.kind }}</span>
            </ListboxItem>
          </ListboxContent>
          <p v-if="!found.length" class="px-5 pb-6 text-muted" role="status">Nothing matches “{{ text }}”.</p>
        </ListboxRoot>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
