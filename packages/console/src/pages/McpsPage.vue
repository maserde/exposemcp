<script setup lang="ts">
import { can, db, relayOf, toolsOf, urlOf } from '@exposemcp/console/data/store.ts';
import { copy, route } from '@exposemcp/console/lib/ui.ts';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import McpForm from '@exposemcp/console/patterns/McpForm.vue';
import { menuFor } from '@exposemcp/console/patterns/mcp-actions.ts';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseSelect from '@exposemcp/console/ui/BaseSelect.vue';
import RowMenu from '@exposemcp/console/ui/RowMenu.vue';
import SearchSelect from '@exposemcp/console/ui/SearchSelect.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { Plus } from '@lucide/vue';
import { computed, ref } from 'vue';

const text = ref('');
const show = ref('all');
const relay = ref('all');
const adding = ref(false);
const canAdd = computed(() => can('mcps.configure') && can('relays.read'));
const rows = computed(() =>
  db.mcps.filter(
    (m) =>
      m.name.includes(text.value.trim().toLowerCase()) &&
      (show.value === 'all' || (show.value === 'public') === m.exposed) &&
      (relay.value === 'all' || m.relayId === relay.value),
  ),
);
/** Counts the tools of an MCP that wait for a review. */
const review = (id: string): number => toolsOf(id).filter((t) => t.review !== 'reviewed').length;
/** Clears the search and all filters. */
const clear = (): void => {
  text.value = '';
  show.value = 'all';
  relay.value = 'all';
};
</script>

<template>
  <PageHeader title="MCPs" text="Every MCP that your Relays offer. A new MCP is private until you make it public.">
    <BaseButton v-if="canAdd" variant="primary" @click="adding = true"
      ><Plus class="size-4" aria-hidden="true" />Add MCP</BaseButton
    >
  </PageHeader>
  <NoteBox v-if="route.startsWith('mcp-')" class="mb-4"
    >This MCP does not exist any more. Here are the ones you have.</NoteBox
  >
  <div class="mb-4 grid gap-2 sm:grid-cols-[minmax(0,1fr)_180px_180px]">
    <input v-model="text" type="search" class="field" aria-label="Find an MCP" placeholder="Find an MCP">
    <BaseSelect
      v-model="show"
      label="Visibility"
      :options="[
        { value: 'all', label: 'Public and private' },
        { value: 'public', label: 'Public' },
        { value: 'private', label: 'Private' },
      ]"
    />
    <SearchSelect
      v-model="relay"
      label="Relay"
      search-label="Search Relays"
      :options="[{ value: 'all', label: 'Every Relay' }, ...db.relays.map((r) => ({ value: r.id, label: r.name }))]"
    />
  </div>
  <div class="card overflow-hidden">
    <EmptyState
      v-if="!db.mcps.length"
      title="No MCPs yet"
      text="Write an MCP into mcp.json on a Relay. It then appears here."
      ><BaseButton v-if="canAdd" @click="adding = true">Add MCP</BaseButton></EmptyState
    >
    <EmptyState v-else-if="!rows.length" title="No MCP matches" text="Try another name, or clear the filters."
      ><BaseButton @click="clear">Clear filters</BaseButton></EmptyState
    >
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">Name</th>
          <th class="th">Visibility</th>
          <th class="th">Status</th>
          <th class="th">Tools</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="m in rows" :key="m.id" class="hover:bg-hover">
          <td class="td lead">
            <span class="min-w-0"
              ><a
                :href="`#mcp-${m.id}`"
                class="inline-flex min-h-6 items-center rounded font-semibold hover:underline"
                >{{
                  m.name
                }}</a
              >
              <button
                v-if="m.exposed"
                type="button"
                class="block min-h-6 rounded text-left text-sm break-all text-muted hover:text-fg hover:underline"
                :aria-label="`Copy address of ${m.name}`"
                title="Copy address"
                @click="copy(urlOf(m), 'Copied address')"
              >
                {{ urlOf(m) }}
              </button>
              <span v-else class="block text-sm text-muted">{{
                relayOf(m.relayId) ? `on ${relayOf(m.relayId)?.name}` : ''
              }}</span></span
            >
          </td>
          <td class="td" data-l="Visibility">
            <StatusTag :state="m.uninstalled ? 'uninstalled' : m.exposed ? 'public' : 'private'" />
          </td>
          <td class="td" data-l="Status"><StatusTag :state="m.status" /></td>
          <td class="td" data-l="Tools">
            <span class="mr-2 tabular-nums">{{ toolsOf(m.id).length }}</span><StatusTag
              v-if="review(m.id)"
              state="new"
              :label="`${review(m.id)} to review`"
            />
          </td>
          <td class="td menu text-right"><RowMenu :label="`Actions for ${m.name}`" :items="menuFor(m)" /></td>
        </tr>
      </tbody>
    </table>
  </div>
  <McpForm v-if="adding" v-model:open="adding" />
</template>
