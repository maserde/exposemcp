<script setup lang="ts">
import { changes } from '@exposemcp/console/data/source.ts';
import { can, clientTools, db, isOwnerApp as isOwn, isOwner, mcpOf } from '@exposemcp/console/data/store.ts';
import type { Client, Grant, User } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { ago, confirm } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import GroupPicker from '@exposemcp/console/patterns/GroupPicker.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import ToolSources from '@exposemcp/console/patterns/ToolSources.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { computed, reactive, ref } from 'vue';

const { text, found } = useFilter(
  () => db.clients,
  (c) =>
    `${c.name} ${c.userEmail} ${personOf(c)?.name ?? ''} ${clientTools(c)
      .map((e) => mcpOf(e.tool.mcpId)?.name)
      .join(' ')}`,
);
/** Finds the listed person whose access the app follows. */
const personOf = (c: Client): User | undefined => db.users.find((u) => u.id === c.listedUserId);
/** Explains where the access of an app of somebody else comes from. */
const sourceOf = (c: Client): string => {
  const person = personOf(c);
  if (!can('users.read')) {
    return 'Your role cannot see this person';
  }
  return person ? `Follows ${person.name ?? person.email}` : 'This person is not on your people list';
};

/** Tells if the access of the app can change here. */
const canEdit = (c: Client): boolean => isOwner() && isOwn(c);
/** Tells if the person can block or forget the app. Only the owner changes the apps of the owner. */
const canManage = (c: Client): boolean => isOwner() || (can('clients.manage') && !isOwn(c));

const open = ref(false);
const app = ref<Client>();
const f = reactive({ groups: [] as string[], access: [] as Grant[] });
const tried = ref(false);
const hasAccess = computed(() => f.groups.length > 0 || f.access.length > 0);
/** Opens the details and the access of an app. */
function show(c: Client): void {
  app.value = { ...c };
  tried.value = false;
  Object.assign(f, { groups: [...c.mcpToolGroupIds], access: JSON.parse(JSON.stringify(c.access)) });
  open.value = true;
}
/** Checks and saves the access of an own app. */
async function save(): Promise<void> {
  tried.value = true;
  const own = app.value;
  if (!own || !hasAccess.value) {
    return;
  }
  const next = { mcpToolGroupIds: [...f.groups], access: [...f.access] };
  const isSaved = await change(
    () => changes().saveAccess('client', own.id, next, own),
    `Access of ${own.name} is saved`,
  );
  open.value = !isSaved;
}
/** Lets a blocked app work again with the access that it had. */
const unblock = (c: Client): Promise<boolean> =>
  change(() => changes().setClientStatus(c, 'active'), `${c.name} is active again`);
/** Blocks an app and offers undo. */
const block = (c: Client): Promise<boolean> =>
  change(() => changes().setClientStatus(c, 'revoked'), `${c.name} is blocked`, { undo: () => void unblock(c) });
/** Asks, then deletes an app. */
function forget(c: Client): void {
  confirm({
    title: `Forget ${c.name}?`,
    body: 'The Hub deletes this app and its access. The app can connect again with a new Allow. To keep it out, block it instead.',
    action: 'Forget app',
    danger: true,
    run: () => change(() => changes().forgetClient(c), `${c.name} is forgotten`),
  });
}
/** Returns the actions that are possible for an app now. */
function items(c: Client): MenuItem[] {
  const canWork = isOwn(c) || personOf(c) !== undefined;
  if (!canManage(c)) {
    return [{ label: 'See access', run: () => show(c) }];
  }
  const list: MenuItem[] = [{ label: isOwn(c) ? 'Change access' : 'See access', run: () => show(c) }];
  if (c.status === 'active') {
    list.push({ label: 'Block', danger: true, run: () => void block(c) });
  } else if (canWork) {
    list.push({ label: 'Unblock', run: () => void unblock(c) });
  }
  return [...list, { label: 'Forget', danger: true, run: () => forget(c) }];
}
</script>

<template>
  <PageHeader
    title="Apps"
    text="AI apps of you and of people on your list. An app works as soon as its person clicks Allow. Everyone else is refused."
  />
  <SearchBar v-model="text" label="Search apps, people or MCPs" :found="found.length" :total="db.clients.length" />
  <div class="card overflow-hidden">
    <EmptyState
      v-if="!db.clients.length"
      title="No apps yet"
      text="Copy the address of a public MCP or a group link and add it to your AI app. Sign in and click Allow. The app then appears here."
      ><BaseButton href="#mcps">Go to MCPs</BaseButton></EmptyState
    >
    <NoMatch v-else-if="!found.length" v-model="text" />
    <table v-else class="table">
      <thead>
        <tr>
          <th class="th">App</th>
          <th class="th">Status</th>
          <th class="th">Access</th>
          <th class="th">Last used</th>
          <th class="th"><span class="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in found" :key="c.id" class="hover:bg-hover">
          <td class="td lead">
            <span class="min-w-0"
              ><button
                type="button"
                class="min-h-6 rounded text-left font-semibold break-words hover:underline"
                @click="show(c)"
              >
                {{ c.name }}
              </button><span class="block text-sm break-all text-muted">{{ c.userEmail }}</span></span
            >
          </td>
          <td class="td" data-l="Status"><StatusTag :state="c.status" /></td>
          <td class="td" data-l="Access">
            <span v-if="c.status === 'revoked'" class="text-muted">None while blocked</span
            ><span v-else
              ><AccessSummary :list="clientTools(c)" :unknown="!isOwn(c) && !can('users.read')" /><span
                v-if="!isOwn(c)"
                class="block text-sm text-muted"
                >{{
                  sourceOf(c)
                }}</span
              ></span
            >
          </td>
          <td class="td whitespace-nowrap" data-l="Last used">{{ ago(c.lastUsedAt) }}</td>
          <td class="td menu text-right">
            <RowMenu :label="`Actions for ${c.name} of ${c.userEmail}`" :items="items(c)" />
          </td>
        </tr>
      </tbody>
    </table>
  </div>

  <BaseDialog
    v-if="app"
    v-model:open="open"
    sheet
    :title="canEdit(app) ? `Change access of ${app.name}` : `Access of ${app.name}`"
    description="The app chose its own name, so the name proves nothing. Check the return address."
  >
    <div class="grid gap-6">
      <dl class="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2">
        <dt class="text-muted">Person</dt>
        <dd class="break-all">{{ app.userEmail }}</dd>
        <dt class="text-muted">Returns to</dt>
        <dd><code v-for="u in app.redirectUris" :key="u" class="block break-all">{{ u }}</code></dd>
        <dt class="text-muted">Client ID</dt>
        <dd><code class="break-all">{{ app.clientId ?? 'None' }}</code></dd>
        <dt class="text-muted">Connected</dt>
        <dd>{{ ago(app.createdAt) }}</dd>
      </dl>
      <div v-if="!canEdit(app)">
        <h3 class="mb-2 font-semibold">What it may use</h3>
        <p v-if="!isOwn(app)" class="mb-4">
          {{ sourceOf(app) }}. {{ personOf(app) ? 'Change the access' : 'Add the person' }} on the
          <a href="#people" class="link">People</a> page.
        </p>
        <ToolSources :list="clientTools(app)" :unknown="!isOwn(app) && !can('users.read')" />
      </div>
      <template v-else>
        <div>
          <h3 class="mb-2 font-semibold">MCP tool groups</h3>
          <GroupPicker v-model="f.groups" />
        </div>
        <div>
          <h3 class="font-semibold">Direct access</h3>
          <p class="mb-2 text-sm text-muted">Added on top of the groups. It never takes a tool away.</p>
          <AccessPicker :key="app.id" v-model="f.access" />
        </div>
        <p v-if="tried && !hasAccess" role="alert" class="text-sm text-bad">Choose a group or at least one tool.</p>
      </template>
    </div>
    <template #footer>
      <BaseButton v-if="!canEdit(app)" @click="open = false">Close</BaseButton>
      <template v-else
        ><BaseButton @click="open = false">Cancel</BaseButton
        ><BaseButton variant="primary" @click="save">Save access</BaseButton></template
      >
    </template>
  </BaseDialog>
</template>
