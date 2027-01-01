<script setup lang="ts">
import { changes } from '@exposemcp/console/data/source.ts';
import {
  can,
  db,
  effectiveTools,
  isOwner,
  isOwnerApp,
  linkUrlOf,
  mcpOf,
  prefixOf,
  seesAccess,
} from '@exposemcp/console/data/store.ts';
import type { Grant, McpToolGroup } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { MAX_GROUP_LABEL_CHARS, repeated } from '@exposemcp/console/lib/group-link.ts';
import { resourceNameError } from '@exposemcp/console/lib/names.ts';
import { confirm, copy } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import CheckList from '@exposemcp/console/patterns/CheckList.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import GroupLinkForm from '@exposemcp/console/patterns/GroupLinkForm.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import ToolSources from '@exposemcp/console/patterns/ToolSources.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { Plus } from '@lucide/vue';
import { computed, reactive, ref } from 'vue';

/* Apps of listed people follow the person, so only apps of the owner can have a group. */
const ownApps = computed(() => db.clients.filter((c) => c.status === 'active' && isOwnerApp(c)));
/** Names everybody who has a group. */
const members = (id: string): string[] => [
  ...db.users.filter((u) => u.mcpToolGroupIds.includes(id)).map((u) => u.name ?? u.email),
  ...db.keys.filter((k) => k.status === 'active' && k.mcpToolGroupIds.includes(id)).map((k) => `${k.name} (API key)`),
  ...ownApps.value.filter((c) => c.mcpToolGroupIds.includes(id)).map((c) => `${c.name} (your app)`),
];
/** Names who has a group, or counts them when the role of the reader cannot see all of them. */
const givenTo = (g: McpToolGroup): string => {
  const isKnown = can('users.read') && can('api_keys.read') && can('clients.read');
  const count = g.userCount + g.apiKeyCount + g.clientCount;
  return isKnown ? members(g.id).join(', ') || 'Nobody yet' : `${count} in total`;
};
/* Only holders that this person may change. Apps of the owner belong to the owner. */
const holders = computed(() => [
  ...(can('users.manage') ? db.users : []).map((u) => ({
    id: u.id,
    label: u.name ?? u.email,
    hint: u.name ? u.email : undefined,
    tag: 'Person',
    kind: 'user' as const,
    ref: u,
  })),
  ...(can('api_keys.manage') ? db.keys : [])
    .filter((k) => k.status === 'active')
    .map((k) => ({ id: k.id, label: k.name, hint: undefined, tag: 'API key', kind: 'key' as const, ref: k })),
  ...(isOwner() ? ownApps.value : []).map((c) => ({
    id: c.id,
    label: c.name,
    hint: undefined,
    tag: 'Your app',
    kind: 'client' as const,
    ref: c,
  })),
]);
const { text, found } = useFilter(
  () => db.groups,
  (g) => `${g.name} ${g.label ?? ''} ${g.access.map((a) => mcpOf(a.mcpId)?.name).join(' ')} ${members(g.id).join(' ')}`,
);
const NO_MEMBERS = { userCount: 0, apiKeyCount: 0, clientCount: 0 };
/** Tells if the person may change groups. Without the names of tools, a change would be blind. */
const canEdit = computed(() => can('mcp_tool_groups.manage') && seesAccess());
const open = ref(false);
const group = ref<McpToolGroup>();
const formKey = ref(0);
const error = ref('');
const accessError = ref('');
const f = reactive({ name: '', label: '', access: [] as Grant[], members: [] as string[] });
/** Opens the form for a new or an existing group. */
function edit(g?: McpToolGroup): void {
  group.value = g && { ...g };
  error.value = '';
  accessError.value = '';
  formKey.value++;
  Object.assign(f, {
    name: g?.name ?? '',
    label: g?.label ?? '',
    access: JSON.parse(JSON.stringify(g?.access ?? [])),
    members: g ? holders.value.filter((h) => h.ref.mcpToolGroupIds.includes(g.id)).map((h) => h.id) : [],
  });
  open.value = true;
}
/** Explains which prefix two MCPs of a group with an enabled link would share, or returns an empty text. */
function prefixProblem(g: McpToolGroup, access: Grant[]): string {
  const [prefix] = g.link.enabled ? repeated(access.map((a) => prefixOf(g, a.mcpId))) : [];
  return prefix
    ? `Two MCPs would have the prefix “${prefix}” in the group link. Change the prefix in the group link first.`
    : '';
}
const seen = ref<McpToolGroup>();
const seeOpen = ref(false);
/** Shows the tools of a group, without a way to change them. */
function see(g: McpToolGroup): void {
  seen.value = g;
  seeOpen.value = true;
}
const linkOpen = ref(false);
const linkGroup = ref<McpToolGroup>();
const linkKey = ref(0);
/** Opens the settings of the group link. */
function editLink(g: McpToolGroup): void {
  linkGroup.value = g;
  linkKey.value++;
  linkOpen.value = true;
}
/** Gives the group to the chosen people, keys and apps, and takes it from the others. */
async function saveMembers(id: string): Promise<void> {
  const failed: string[] = [];
  let reason: unknown;
  for (const { ref: holder, kind, label } of holders.value) {
    const has = holder.mcpToolGroupIds.includes(id);
    if (has === f.members.includes(holder.id)) {
      continue;
    }
    const mcpToolGroupIds = has ? holder.mcpToolGroupIds.filter((x) => x !== id) : [...holder.mcpToolGroupIds, id];
    try {
      await changes().saveAccess(kind, holder.id, { mcpToolGroupIds }, holder);
    } catch (problem) {
      failed.push(label);
      reason ??= problem;
    }
  }
  if (failed.length) {
    throw new Error(
      `The group is saved, but not for ${failed.join(', ')}. ${reason instanceof Error ? reason.message : ''}`,
      { cause: reason },
    );
  }
}
/** Checks the form and saves the group with its members. */
async function save(): Promise<void> {
  const name = f.name.trim();
  error.value =
    resourceNameError(name) ||
    (db.groups.some((g) => g.name === name && g.id !== group.value?.id) ? 'Another group already has this name.' : '');
  if (error.value) {
    return;
  }
  accessError.value = group.value ? prefixProblem(group.value, f.access) : '';
  if (accessError.value) {
    return;
  }
  const access = [...f.access];
  const isSaved = await change(async () => {
    // After a problem halfway, the form saves the same group again instead of a second one.
    if (!group.value) {
      const id = await changes().addGroup(name, access);
      group.value = {
        id,
        name,
        label: null,
        access,
        link: { enabled: false, hostname: null },
        prefixes: [],
        ...NO_MEMBERS,
      };
    }
    const label = f.label.trim() || null;
    await changes().updateGroup(group.value.id, { name, label, access }, group.value.access);
    group.value = { ...group.value, name, label, access };
    await saveMembers(group.value.id);
  }, `Group ${name} is saved`);
  open.value = !isSaved;
}
/** Asks, then deletes a group. */
function remove(g: McpToolGroup): void {
  const names = members(g.id);
  confirm({
    title: `Delete group ${g.name}?`,
    body: `${
      names.length ? `${names.join(', ')} will lose the access that comes from this group.` : 'Nobody uses this group.'
    }${g.link.enabled ? ' Its group link stops working.' : ''}`,
    action: 'Delete group',
    danger: true,
    run: () => change(() => changes().removeGroup(g), `Group ${g.name} is deleted`),
  });
}
/** Returns the actions that are possible for a group now. */
const menuOf = (g: McpToolGroup): MenuItem[] => [
  ...(canEdit.value
    ? [
        { label: 'Edit', run: () => edit(g) },
        { label: 'Group link', run: () => editLink(g) },
      ]
    : [{ label: 'See tools', run: () => see(g) }]),
  ...(g.link.enabled
    ? [{ label: 'Copy link address', run: () => void copy(linkUrlOf(g) ?? '', 'Copied address') }]
    : []),
  ...(can('mcp_tool_groups.manage') ? [{ label: 'Delete', danger: true, run: () => remove(g) }] : []),
];
</script>

<template>
  <PageHeader
    title="MCP tool groups"
    text="Give people, API keys and your own apps the same access, and change it in one place."
    ><BaseButton v-if="canEdit" variant="primary" @click="edit()"
      ><Plus class="size-4" aria-hidden="true" />Create group</BaseButton
    ></PageHeader
  >
  <SearchBar v-model="text" label="Search groups, MCPs or people" :found="found.length" :total="db.groups.length" />
  <div class="card overflow-hidden">
    <EmptyState
      v-if="!db.groups.length"
      title="No groups yet"
      text="A group is a named set of tools, such as “family” or “ops”."
      ><BaseButton v-if="canEdit" @click="edit()">Create group</BaseButton></EmptyState
    >
    <NoMatch v-else-if="!found.length" v-model="text" />
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">Group</th>
          <th class="th">Can use</th>
          <th class="th">Given to</th>
          <th class="th">Group link</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="g in found" :key="g.id" class="hover:bg-hover">
          <td class="td lead">
            <span class="min-w-0"
              ><button
                type="button"
                class="min-h-6 rounded text-left font-semibold break-words hover:underline"
                @click="canEdit ? edit(g) : see(g)"
              >
                {{ g.name }}
              </button><span v-if="g.label" class="block text-sm break-words text-muted">{{ g.label }}</span></span
            >
          </td>
          <td class="td" data-l="Can use">
            <AccessSummary :list="effectiveTools({ access: g.access, mcpToolGroupIds: [] })" />
          </td>
          <td class="td" data-l="Given to">{{ givenTo(g) }}</td>
          <td class="td" data-l="Group link">
            <span
              ><StatusTag :state="g.link.enabled ? 'public' : 'private'" :label="g.link.enabled ? 'On' : 'Off'" /><code
                v-if="g.link.enabled && !canEdit"
                class="mt-1 block text-sm break-all text-muted"
                >{{
                  linkUrlOf(g)
                }}</code
              ><button
                v-if="canEdit"
                type="button"
                class="link mt-1 block min-h-6"
                :aria-label="`${g.link.enabled ? 'Change' : 'Set up'} group link of ${g.name}`"
                @click="editLink(g)"
              >
                {{ g.link.enabled ? 'Change' : 'Set up' }}
              </button></span
            >
          </td>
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
      <FormField
        v-slot="{ id, described }"
        label="Label (optional)"
        hint="A readable text for people, such as “Family devices”."
        ><input
          :id="id"
          v-model="f.label"
          class="field"
          autocomplete="off"
          :maxlength="MAX_GROUP_LABEL_CHARS"
          :aria-describedby="described"
        ></FormField
      >
      <div>
        <h3 class="mb-2 font-semibold">What the group may use</h3>
        <AccessPicker v-model="f.access" />
        <p v-if="accessError" role="alert" class="mt-2 text-sm text-bad">{{ accessError }}</p>
      </div>
      <div v-if="holders.length">
        <h3 class="font-semibold">Given to</h3>
        <p class="mb-2 text-sm text-muted">
          A change counts from the next request. Apps of other people follow the person.
        </p>
        <CheckList v-model="f.members" :items="holders" label="Search people, API keys and apps" />
      </div>
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="group-form">{{
        group ? 'Save group' : 'Create group'
      }}</BaseButton></template
    >
  </BaseDialog>
  <BaseDialog v-if="seen" v-model:open="seeOpen" sheet :title="`Tools of ${seen.name}`">
    <ToolSources
      :list="effectiveTools({ access: seen.access, mcpToolGroupIds: [] }).map(({ tool }) => ({ tool, sources: [] }))"
    />
    <template #footer><BaseButton @click="seeOpen = false">Close</BaseButton></template>
  </BaseDialog>
  <GroupLinkForm v-if="linkGroup" :key="linkKey" v-model:open="linkOpen" :group="linkGroup" />
</template>
