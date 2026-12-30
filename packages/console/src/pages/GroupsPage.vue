<script setup lang="ts">
import { db, effectiveTools, mcpOf, removeGroup, uid } from '@exposemcp/console/data/store.ts';
import type { Grant, McpToolGroup } from '@exposemcp/console/data/types.ts';
import { confirm, toast } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import CheckList from '@exposemcp/console/patterns/CheckList.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import { Plus } from '@lucide/vue';
import { computed, reactive, ref } from 'vue';

/** Names everybody who has a group. */
const members = (id: string): string[] => [
  ...db.users.filter((u) => u.mcpToolGroupIds.includes(id)).map((u) => u.name ?? u.email),
  ...db.keys.filter((k) => k.status === 'active' && k.mcpToolGroupIds.includes(id)).map((k) => `${k.name} (API key)`),
];
const holders = computed(() => [
  ...db.users.map((u) => ({
    id: u.id,
    label: u.name ?? u.email,
    hint: u.name ? u.email : undefined,
    tag: 'Person',
    ref: u,
  })),
  ...db.keys
    .filter((k) => k.status === 'active')
    .map((k) => ({ id: k.id, label: k.name, hint: undefined, tag: 'API key', ref: k })),
]);
const { text, found } = useFilter(
  () => db.groups,
  (g) => `${g.name} ${g.access.map((a) => mcpOf(a.mcpId)?.name).join(' ')} ${members(g.id).join(' ')}`,
);
const open = ref(false);
const group = ref<McpToolGroup>();
const formKey = ref(0);
const error = ref('');
const f = reactive({ name: '', access: [] as Grant[], members: [] as string[] });
/** Opens the form for a new or an existing group. */
function edit(g?: McpToolGroup): void {
  group.value = g;
  error.value = '';
  formKey.value++;
  Object.assign(f, {
    name: g?.name ?? '',
    access: JSON.parse(JSON.stringify(g?.access ?? [])),
    members: g ? holders.value.filter((h) => h.ref.mcpToolGroupIds.includes(g.id)).map((h) => h.id) : [],
  });
  open.value = true;
}
/** Checks the form and saves the group with its members. */
function save(): void {
  const name = f.name.trim();
  if (!name) {
    error.value = 'Enter a name.';
    return;
  }
  if (db.groups.some((g) => g.name === name && g.id !== group.value?.id)) {
    error.value = 'Another group already has this name.';
    return;
  }
  const id = group.value?.id ?? uid('grp');
  if (group.value) {
    Object.assign(group.value, { name, access: f.access });
  } else {
    db.groups.push({ id, name, access: [...f.access] });
  }
  for (const h of holders.value) {
    const others = h.ref.mcpToolGroupIds.filter((x) => x !== id);
    h.ref.mcpToolGroupIds = f.members.includes(h.id) ? [...others, id] : others;
  }
  toast(`Group ${name} is saved`);
  open.value = false;
}
/** Asks, then deletes a group. */
function remove(g: McpToolGroup): void {
  const names = members(g.id);
  confirm({
    title: `Delete group ${g.name}?`,
    body: names.length
      ? `${names.join(', ')} will lose the access that comes from this group.`
      : 'Nobody uses this group.',
    action: 'Delete group',
    danger: true,
    run: () => {
      removeGroup(g.id);
      toast(`Group ${g.name} is deleted`);
    },
  });
}
/** Returns the actions that are possible for a group now. */
const menuOf = (g: McpToolGroup): MenuItem[] => [
  { label: 'Edit', run: () => edit(g) },
  { label: 'Delete', danger: true, run: () => remove(g) },
];
</script>

<template>
  <PageHeader
    title="MCP tool groups"
    text="Give several people or API keys the same access, and change it in one place."
    ><BaseButton variant="primary" @click="edit()"
      ><Plus class="size-4" aria-hidden="true" />Create group</BaseButton
    ></PageHeader
  >
  <SearchBar v-model="text" label="Search groups, MCPs or people" :found="found.length" :total="db.groups.length" />
  <div class="card overflow-hidden">
    <EmptyState
      v-if="!db.groups.length"
      title="No groups yet"
      text="A group is a named set of tools, such as “family” or “ops”."
      ><BaseButton @click="edit()">Create group</BaseButton></EmptyState
    >
    <NoMatch v-else-if="!found.length" v-model="text" />
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">Group</th>
          <th class="th">Can use</th>
          <th class="th">Given to</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="g in found" :key="g.id" class="hover:bg-hover">
          <td class="td lead">
            <button
              type="button"
              class="min-h-6 rounded text-left font-semibold break-words hover:underline"
              @click="edit(g)"
            >
              {{ g.name }}
            </button>
          </td>
          <td class="td" data-l="Can use">
            <AccessSummary :list="effectiveTools({ access: g.access, mcpToolGroupIds: [] })" />
          </td>
          <td class="td" data-l="Given to">{{ members(g.id).join(', ') || 'Nobody yet' }}</td>
          <td class="td menu text-right"><RowMenu :label="`Actions for ${g.name}`" :items="menuOf(g)" /></td>
        </tr>
      </tbody>
    </table>
  </div>
  <BaseDialog v-model:open="open" sheet :title="group ? `Edit group ${group.name}` : 'Create a group'">
    <form id="group-form" :key="formKey" class="grid gap-6" novalidate @submit.prevent="save">
      <FormField v-slot="{ id, invalid, described }" label="Name" :error="error"
        ><input
          :id="id"
          v-model="f.name"
          class="field"
          autocomplete="off"
          :aria-invalid="invalid"
          :aria-describedby="described"
        ></FormField
      >
      <div>
        <h3 class="mb-2 font-semibold">What the group may use</h3>
        <AccessPicker v-model="f.access" />
      </div>
      <div>
        <h3 class="font-semibold">Given to</h3>
        <p class="mb-2 text-sm text-muted">Your own apps cannot be in a group. Give them access on the Apps page.</p>
        <CheckList v-model="f.members" :items="holders" label="Search people and API keys" />
      </div>
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="group-form">{{
        group ? 'Save group' : 'Create group'
      }}</BaseButton></template
    >
  </BaseDialog>
</template>
