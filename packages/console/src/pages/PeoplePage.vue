<script setup lang="ts">
import type { Invitation } from '@exposemcp/console/data/changes.ts';
import { changes } from '@exposemcp/console/data/source.ts';
import { can, db, effectiveTools, groupOf, hub, seesAccess } from '@exposemcp/console/data/store.ts';
import type { Grant, User } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { confirm, plural, toast } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import GroupPicker from '@exposemcp/console/patterns/GroupPicker.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import ToolSources from '@exposemcp/console/patterns/ToolSources.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { Plus } from '@lucide/vue';
import { computed, reactive, ref } from 'vue';

/* The Hub sends an invitation, but does not save what became of it. */
const hasInvitations = computed(() => db.users.some((u) => u.invitation));
/** Names the MCP tool groups of a person. */
const groupsOf = (u: User): string => u.mcpToolGroupIds.map((id) => groupOf(id)?.name).join(', ');
const { text, found } = useFilter(
  () => db.users,
  (u) => `${u.name ?? ''} ${u.email} ${groupsOf(u)}`,
);
const open = ref(false);
const user = ref<User>();
const formKey = ref(0);
const f = reactive({ email: '', groups: [] as string[], access: [] as Grant[] });
const tried = ref(false);
/* A login service without invitations gives an address, which the owner sends. */
const loginUrl = ref('');
const loginEmail = ref('');
const loginOpen = ref(false);
/** Tells if the person may change access. Without all rights to read, a change would be blind. */
const canEdit = computed(() => can('users.manage') && seesAccess());
const existing = computed(() =>
  db.clients.filter((c) => c.userEmail.toLowerCase() === f.email.trim().toLowerCase() && !c.listedUserId),
);
const result = computed(() => effectiveTools({ access: f.access, mcpToolGroupIds: f.groups }));
const emailError = computed(() => {
  const email = f.email.trim().toLowerCase();
  if (user.value) {
    return '';
  }
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return 'Enter an email address, such as ana@example.com.';
  }
  return email === hub.ownerEmail?.toLowerCase()
    ? 'You are the owner. You do not need to be on this list.'
    : db.users.some((u) => u.email === email)
      ? 'This person is already on the list.'
      : '';
});
const accessError = computed(() => (f.groups.length || f.access.length ? '' : 'Choose a group or at least one tool.'));

/** Opens the form for a new or an existing person. */
function edit(u?: User): void {
  user.value = u && { ...u };
  tried.value = false;
  formKey.value++;
  Object.assign(f, {
    email: u?.email ?? '',
    groups: [...(u?.mcpToolGroupIds ?? [])],
    access: JSON.parse(JSON.stringify(u?.access ?? [])),
  });
  open.value = true;
}
/** Tells what became of an invitation. */
function tell(email: string, invitation: Invitation | undefined): void {
  if (invitation?.status === 'sent') {
    toast(`Invitation sent to ${email}`);
  } else if (invitation?.status === 'failed') {
    toast(`${email} is on the list, but got no invitation. ${invitation.reason}`, { tone: 'bad' });
  } else if (invitation) {
    loginUrl.value = invitation.loginUrl;
    loginEmail.value = email;
    loginOpen.value = true;
  }
}
/** Checks the form, then invites the person or saves the access. */
async function save(): Promise<void> {
  tried.value = true;
  if (emailError.value || (!user.value && accessError.value)) {
    return;
  }
  const next = { mcpToolGroupIds: [...f.groups], access: [...f.access] };
  const person = user.value;
  if (person) {
    const done = `Access of ${person.name ?? person.email} is saved`;
    open.value = !(await change(() => changes().saveAccess('user', person.id, next, person), done));
    return;
  }
  const email = f.email.trim().toLowerCase();
  let invitation: Invitation | undefined;
  const isSaved = await change(async () => {
    invitation = await changes().addUser(email, next);
  });
  if (isSaved) {
    open.value = false;
    tell(email, invitation);
  }
}
/** Sends the invitation again. */
async function invite(u: User): Promise<void> {
  let invitation: Invitation | undefined;
  await change(async () => {
    invitation = await changes().inviteUser(u);
  });
  tell(u.email, invitation);
}
/** Asks, then removes a person and blocks their apps. */
function remove(u: User): void {
  const n = db.clients.filter((c) => c.listedUserId === u.id).length;
  confirm({
    title: `Remove ${u.name ?? u.email}?`,
    body: `All their apps are blocked at once${n ? ` (${plural(n, 'app')})` : ''}, and they can no longer sign in here.`,
    action: 'Remove person',
    danger: true,
    run: () => change(() => changes().removeUser(u), `${u.name ?? u.email} is removed`),
  });
}
/** Returns the actions that are possible for a person now. */
const menuOf = (u: User): MenuItem[] =>
  !canEdit.value
    ? [{ label: 'See access', run: () => edit(u) }]
    : [
        { label: 'Change access', run: () => edit(u) },
        ...(u.invitation === 'accepted' ? [] : [{ label: 'Send invitation again', run: () => void invite(u) }]),
        { label: 'Remove', danger: true, run: () => remove(u) },
      ];
</script>

<template>
  <PageHeader title="People" text="Share MCPs with people you trust. Their apps work as soon as they click Allow."
    ><BaseButton v-if="canEdit" variant="primary" @click="edit()"
      ><Plus class="size-4" aria-hidden="true" />Add person</BaseButton
    ></PageHeader
  >
  <SearchBar v-model="text" label="Search people or groups" :found="found.length" :total="db.users.length" />
  <div class="card overflow-hidden">
    <EmptyState
      v-if="!db.users.length"
      title="Nobody here yet"
      text="Add a person by email. They get an invitation and sign in with that email."
      ><BaseButton v-if="canEdit" @click="edit()">Add person</BaseButton></EmptyState
    >
    <NoMatch v-else-if="!found.length" v-model="text" />
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">Person</th>
          <th v-if="hasInvitations" class="th">Invitation</th>
          <th class="th">Groups</th>
          <th class="th">Can use</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="u in found" :key="u.id" class="hover:bg-hover">
          <td class="td lead">
            <span class="min-w-0"
              ><button
                type="button"
                class="min-h-6 rounded text-left font-semibold break-all hover:underline"
                @click="edit(u)"
              >
                {{ u.name ?? u.email }}
              </button><span class="block text-sm break-all text-muted">{{
                u.name ? u.email : 'Has not signed in yet'
              }}</span></span
            >
          </td>
          <td v-if="u.invitation" class="td" data-l="Invitation">
            <span
              ><StatusTag :state="u.invitation === 'failed' ? 'inviteFailed' : u.invitation" /><button
                v-if="u.invitation === 'failed'"
                type="button"
                class="link mt-1 block min-h-6"
                @click="invite(u)"
              >
                Send again
              </button></span
            >
          </td>
          <td class="td" data-l="Groups">{{ groupsOf(u) || 'None' }}</td>
          <td class="td" data-l="Can use"><AccessSummary :list="effectiveTools(u)" /></td>
          <td class="td menu text-right"><RowMenu :label="`Actions for ${u.email}`" :items="menuOf(u)" /></td>
        </tr>
      </tbody>
    </table>
  </div>

  <BaseDialog
    v-model:open="open"
    sheet
    :title="user ? (user.name ?? user.email) : 'Add a person'"
    :description="
      user
        ? 'All apps of this person have the same access.'
        : 'They get an invitation email and must sign in with exactly this address.'
    "
  >
    <form id="person-form" :key="formKey" class="grid gap-6" novalidate @submit.prevent="save">
      <FormField v-if="!user" v-slot="{ id, invalid, described }" label="Email" :error="tried ? emailError : ''"
        ><input
          :id="id"
          v-model="f.email"
          type="email"
          class="field"
          autocomplete="off"
          :aria-invalid="invalid"
          :aria-describedby="described"
        ></FormField
      >
      <NoteBox v-if="!user && existing.length" tone="warn"
        >This person already has {{ plural(existing.length, 'app') }}. From now on, the access below replaces the access
        of those apps.</NoteBox
      >
      <div v-if="canEdit">
        <h3 class="mb-2 font-semibold">MCP tool groups</h3>
        <GroupPicker v-model="f.groups" />
      </div>
      <div v-if="canEdit">
        <h3 class="font-semibold">Direct access</h3>
        <p class="mb-2 text-sm text-muted">Added on top of the groups. It never takes a tool away.</p>
        <AccessPicker v-model="f.access" />
      </div>
      <p v-if="tried && !user && accessError" role="alert" class="text-sm text-bad">{{ accessError }}</p>
      <div>
        <h3 class="mb-2 font-semibold">
          {{ canEdit ? 'Result: ' : '' }}{{ seesAccess() ? plural(result.length, 'tool') : 'Tools' }}
        </h3>
        <ToolSources :list="result" />
      </div>
    </form>
    <template #footer
      ><BaseButton @click="open = false">{{ canEdit ? 'Cancel' : 'Close' }}</BaseButton
      ><BaseButton v-if="canEdit" variant="primary" type="submit" form="person-form">{{
        user ? 'Save access' : 'Send invitation'
      }}</BaseButton></template
    >
  </BaseDialog>
  <BaseDialog
    v-model:open="loginOpen"
    :title="`${loginEmail} is on the list`"
    description="Your login provider sends no invitations. Send this address to the person yourself."
  >
    <CopyField :value="loginUrl" label="login address" />
    <template #footer><BaseButton variant="primary" @click="loginOpen = false">Done</BaseButton></template>
  </BaseDialog>
</template>
