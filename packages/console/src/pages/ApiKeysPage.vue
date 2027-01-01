<script setup lang="ts">
import type { Access } from '@exposemcp/console/data/changes.ts';
import { changes } from '@exposemcp/console/data/source.ts';
import { can, db, effectiveTools, expiresSoon, mcpOf, seesAccess, urlOf } from '@exposemcp/console/data/store.ts';
import type { ApiKey, Grant } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { ago, confirm, day } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import GroupPicker from '@exposemcp/console/patterns/GroupPicker.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import BaseSelect from '@exposemcp/console/ui/BaseSelect.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { Plus } from '@lucide/vue';
import { computed, reactive, ref, watch } from 'vue';

const DAY = 86_400_000;
const { text, found } = useFilter(
  () => db.keys,
  (k) => `${k.name} ${k.keyHint}`,
);
const open = ref(false);
const key = ref<ApiKey>();
const formKey = ref(0);
const tried = ref(false);
const f = reactive({ name: '', days: '90', groups: [] as string[], access: [] as Grant[] });
const secret = ref('');
const secretOpen = ref(false);
const made = ref<Access & { name: string }>();
/** Tells if the person may give access to a key. Without all rights to read, a change would be blind. */
const canEdit = computed(() => can('api_keys.manage') && seesAccess());
const lifetimes = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: '3650', label: '10 years', hint: 'The longest possible' },
];
/** Returns the problem with the name, or an empty text. */
const nameError = (): string =>
  key.value
    ? ''
    : !f.name.trim()
      ? 'Enter a name, such as the script that uses it.'
      : db.keys.some((k) => k.name === f.name.trim())
        ? 'Another key already has this name.'
        : '';

/** Opens the form for a new or an existing key. */
function edit(k?: ApiKey): void {
  key.value = k && { ...k };
  tried.value = false;
  formKey.value++;
  Object.assign(f, {
    name: k?.name ?? '',
    days: '90',
    groups: [...(k?.mcpToolGroupIds ?? [])],
    access: JSON.parse(JSON.stringify(k?.access ?? [])),
  });
  open.value = true;
}
/** Checks the form and saves the key. */
async function save(): Promise<void> {
  tried.value = true;
  if (nameError() || !(f.groups.length || f.access.length)) {
    return;
  }
  const next = { access: [...f.access], mcpToolGroupIds: [...f.groups] };
  const old = key.value;
  if (old) {
    const done = `Access of ${old.name} is saved`;
    open.value = !(await change(() => changes().saveAccess('key', old.id, next, old), done));
    return;
  }
  const name = f.name.trim();
  const isSaved = await change(async () => {
    const created = await changes().addKey(name, Date.now() + Number(f.days) * DAY, next);
    secret.value = created.key;
    made.value = { ...next, name };
  });
  if (isSaved) {
    open.value = false;
    secretOpen.value = true;
  }
}
/* The key is a secret, so the page forgets it with the window. */
watch(secretOpen, (isOpen) => {
  if (!isOpen) {
    secret.value = '';
  }
});
/** Asks, then revokes a key. */
function revoke(k: ApiKey): void {
  confirm({
    title: `Revoke ${k.name}?`,
    body: 'Every script with this key stops working at once. A revoked key can never be active again.',
    action: 'Revoke key',
    danger: true,
    run: () => change(() => changes().revokeKey(k.id), `${k.name} is revoked`),
  });
}
/** Asks, then deletes a key. */
function remove(k: ApiKey): void {
  confirm({
    title: `Delete ${k.name}?`,
    body: `${k.status === 'active' ? 'Every script with this key stops working at once. ' : ''}Its past calls stay in the activity list.`,
    action: 'Delete key',
    danger: true,
    run: () => change(() => changes().removeKey(k.id), `${k.name} is deleted`),
  });
}
/** Returns the address of the first public MCP that the new key can use. */
const firstMcp = (): string => {
  const id =
    made.value &&
    effectiveTools(made.value)
      .map((e) => e.tool.mcpId)
      .find((x) => mcpOf(x)?.exposed);
  const m = id ? mcpOf(id) : undefined;
  return m ? urlOf(m) : '';
};
/** Returns the actions that are possible for a key now. */
const menuOf = (k: ApiKey): MenuItem[] =>
  !can('api_keys.manage')
    ? []
    : [
        ...(k.status === 'active'
          ? [
              ...(canEdit.value ? [{ label: 'Change access', run: () => edit(k) }] : []),
              { label: 'Revoke', danger: true, run: () => revoke(k) },
            ]
          : []),
        { label: 'Delete', danger: true, run: () => remove(k) },
      ];
</script>

<template>
  <PageHeader title="API keys" text="For scripts, and for apps that cannot sign in with OAuth."
    ><BaseButton v-if="canEdit" variant="primary" @click="edit()"
      ><Plus class="size-4" aria-hidden="true" />Create key</BaseButton
    ></PageHeader
  >
  <SearchBar v-model="text" label="Search API keys" :found="found.length" :total="db.keys.length" />
  <div class="card overflow-hidden">
    <EmptyState v-if="!db.keys.length" title="No API keys yet" text="Create a key when a script needs to call a tool."
      ><BaseButton v-if="canEdit" @click="edit()">Create key</BaseButton></EmptyState
    >
    <NoMatch v-else-if="!found.length" v-model="text" />
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">Key</th>
          <th class="th">Status</th>
          <th class="th">Can use</th>
          <th class="th">Expires</th>
          <th class="th">Last used</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="k in found" :key="k.id" class="hover:bg-hover">
          <td class="td lead">
            <span class="min-w-0"
              ><span class="font-semibold break-all">{{ k.name }}</span
              ><code class="block text-muted">{{ k.keyHint }}</code></span
            >
          </td>
          <td class="td" data-l="Status">
            <StatusTag
              :state="expiresSoon(k) ? 'expiring' : k.status"
              :label="k.status === 'revoked' ? 'Revoked' : undefined"
            />
          </td>
          <td class="td" data-l="Can use"><AccessSummary :list="k.status === 'active' ? effectiveTools(k) : []" /></td>
          <td class="td whitespace-nowrap" data-l="Expires">{{ k.expiresAt === null ? 'Never' : day(k.expiresAt) }}</td>
          <td class="td whitespace-nowrap" data-l="Last used">{{ ago(k.lastUsedAt) }}</td>
          <td class="td menu text-right"><RowMenu :label="`Actions for ${k.name}`" :items="menuOf(k)" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <BaseDialog v-model:open="open" sheet :title="key ? `Change access of ${key.name}` : 'Create an API key'">
    <form id="key-form" :key="formKey" class="grid gap-6" novalidate @submit.prevent="save">
      <template v-if="!key">
        <FormField v-slot="{ id, invalid, described }" label="Name" :error="tried ? nameError() : ''"
          ><input
            :id="id"
            v-model="f.name"
            class="field"
            autocomplete="off"
            maxlength="100"
            :aria-invalid="invalid"
            :aria-describedby="described"
          ></FormField
        >
        <FormField v-slot="{ id }" label="Works for"
          ><BaseSelect :id="id" v-model="f.days" :options="lifetimes" /></FormField
        >
      </template>
      <div>
        <h3 class="mb-2 font-semibold">MCP tool groups</h3>
        <GroupPicker v-model="f.groups" />
      </div>
      <div>
        <h3 class="mb-2 font-semibold">Direct access</h3>
        <AccessPicker v-model="f.access" />
      </div>
      <p v-if="tried && !f.groups.length && !f.access.length" role="alert" class="text-sm text-bad">
        Choose a group or at least one tool.
      </p>
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="key-form">{{
        key ? 'Save access' : 'Create key'
      }}</BaseButton></template
    >
  </BaseDialog>

  <BaseDialog
    v-model:open="secretOpen"
    wide
    :title="`${made?.name} is ready`"
    description="Copy the key now. The Hub saves only a hash, so it cannot show the key again."
  >
    <div class="grid gap-4">
      <CopyField :value="secret" label="key" />
      <div>
        <h3 class="mb-2 font-medium">Send it as a header</h3>
        <CopyField :value="`Authorization: Bearer ${secret}`" label="header" />
      </div>
      <div v-if="firstMcp()">
        <h3 class="mb-2 font-medium">To this address</h3>
        <CopyField :value="firstMcp()" label="address" />
      </div>
      <NoteBox v-else>Its MCPs are still private. Make one public before you use the key.</NoteBox>
    </div>
    <template #footer><BaseButton variant="primary" @click="secretOpen = false">I saved the key</BaseButton></template>
  </BaseDialog>
</template>
