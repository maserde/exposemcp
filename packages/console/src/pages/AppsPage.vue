<script setup lang="ts">
import { clientTools, db, mcpOf, OWNER, pendingClients, relayOf, toolsOf } from '@exposemcp/console/data/store.ts';
import type { Client, Grant, User } from '@exposemcp/console/data/types.ts';
import { ago, confirm, toast } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import AccessPicker from '@exposemcp/console/patterns/AccessPicker.vue';
import AccessSummary from '@exposemcp/console/patterns/AccessSummary.vue';
import CheckList from '@exposemcp/console/patterns/CheckList.vue';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import ToolSources from '@exposemcp/console/patterns/ToolSources.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import BaseSwitch from '@exposemcp/console/ui/BaseSwitch.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { computed, ref } from 'vue';

const known = computed(() => db.clients.filter((c) => c.status !== 'pending'));
const { text, found } = useFilter(
  () => known.value,
  (c) =>
    `${c.name} ${c.userEmail} ${personOf(c)?.name ?? ''} ${clientTools(c)
      .map((e) => mcpOf(e.tool.mcpId)?.name)
      .join(' ')}`,
);
/** Finds the listed person whose access the app follows. */
const personOf = (c: Client): User | undefined => db.users.find((u) => u.id === c.listedUserId);
const publicMcps = computed(() =>
  db.mcps.filter((m) => m.exposed).map((m) => ({ id: m.id, label: m.name, hint: relayOf(m.relayId)?.name })),
);

const open = ref(false);
const app = ref<Client>();
const grants = ref<Grant[]>([]);
const remember = ref(false);
const error = ref('');
const approving = computed(() => app.value?.status !== 'active');
const secure = computed(() => app.value?.redirectUris.every((u) => u.startsWith('https://')) ?? false);
/** Opens the access of an app, or its request. */
function edit(c: Client): void {
  app.value = c;
  error.value = '';
  remember.value = c.rememberApp;
  const tools = toolsOf(c.requestedMcpId)
    .filter((t) => t.review !== 'new')
    .map((t) => t.id);
  grants.value =
    c.access.length || !tools.length
      ? (JSON.parse(JSON.stringify(c.access)) as Grant[])
      : [{ mcpId: c.requestedMcpId, includeFutureTools: false, toolIds: tools }];
  open.value = true;
}
/** Approves the app or saves its access. */
function save(): void {
  const c = app.value!;
  if (!grants.value.length) {
    error.value = 'Choose at least one tool.';
    return;
  }
  toast(
    approving.value
      ? `${c.name} is approved. If it stopped waiting, connect it again.`
      : `Access of ${c.name} is saved`,
  );
  Object.assign(c, { access: grants.value, rememberApp: remember.value && secure.value, status: 'active' });
  open.value = false;
}
/** Blocks an app and offers undo. */
function block(c: Client): void {
  const before = c.status;
  c.status = 'revoked';
  open.value = false;
  toast(`${c.name} is blocked`, { undo: () => (c.status = before) });
}
/** Asks, then deletes an app. */
function forget(c: Client): void {
  confirm({
    title: `Forget ${c.name}?`,
    body: 'The Hub deletes this app and its access. The app can ask for access again. To keep it out, block it instead.',
    action: 'Forget app',
    danger: true,
    run: () => {
      db.clients = db.clients.filter((x) => x.id !== c.id);
      toast(`${c.name} is forgotten`);
    },
  });
}
/** Returns the actions that are possible for an app now. */
const items = (c: Client): MenuItem[] => [
  ...(personOf(c)
    ? c.status === 'active'
      ? [{ label: 'See access', run: () => edit(c) }]
      : [
          {
            label: 'Unblock',
            run: (): void => {
              c.status = 'active';
              toast(`${c.name} is active again`);
            },
          },
        ]
    : [{ label: c.status === 'active' ? 'Change access' : 'Approve again', run: () => edit(c) }]),
  ...(c.status === 'active' ? [{ label: 'Block', danger: true, run: () => block(c) }] : []),
  { label: 'Forget', danger: true, run: () => forget(c) },
];

const autoOpen = ref(false);
const autoIds = ref<string[]>([]);
const autoError = ref(false);
/** Turns auto-approval off, or asks for which MCPs it is. */
function auto(on: boolean): void {
  if (on) {
    autoIds.value = [];
    autoError.value = false;
    autoOpen.value = true;
  } else {
    db.autoApproval.enabled = false;
    toast('Auto-approval is off. Access already given stays.');
  }
}
/** Turns auto-approval on for the chosen MCPs. */
function autoSave(): void {
  if (!autoIds.value.length) {
    autoError.value = true;
    return;
  }
  Object.assign(db.autoApproval, { enabled: true, mcpIds: [...autoIds.value] });
  autoOpen.value = false;
  toast('Auto-approval is on. Connect your app now.');
}
</script>

<template>
  <PageHeader
    title="Apps"
    text="AI apps that signed in to use your MCPs. Apps of people on your list follow the access of that person."
  />

  <section v-if="pendingClients.length" aria-labelledby="waiting" class="mb-8">
    <h2 id="waiting" class="mb-3 text-xl font-semibold">Waiting for approval</h2>
    <ul class="grid gap-3 lg:grid-cols-2">
      <li v-for="c in pendingClients" :key="c.id" class="card flex flex-col p-5">
        <div class="flex items-start justify-between gap-3">
          <h3 class="text-lg font-semibold break-words">{{ c.name }}</h3>
          <span class="text-sm whitespace-nowrap text-muted">{{ ago(c.createdAt) }}</span>
        </div>
        <dl class="mt-2 mb-5 grid grid-cols-[84px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <dt class="text-muted">Person</dt>
          <dd class="break-all">
            {{ c.userEmail }} <span v-if="c.userEmail === OWNER" class="text-muted">(you)</span
            ><span v-else class="block text-sm text-warn">Not on your people list</span>
          </dd>
          <dt class="text-muted">Asks for</dt>
          <dd>{{ mcpOf(c.requestedMcpId)?.name }}</dd>
          <dt class="text-muted">Returns to</dt>
          <dd><code v-for="u in c.redirectUris" :key="u" class="block break-all">{{ u }}</code></dd>
        </dl>
        <div class="mt-auto flex gap-2">
          <BaseButton variant="primary" @click="edit(c)">Review request</BaseButton
          ><BaseButton variant="danger" @click="block(c)">Block</BaseButton>
        </div>
      </li>
    </ul>
  </section>

  <section aria-labelledby="known" class="mb-8">
    <h2 id="known" class="mb-3 text-xl font-semibold">All apps</h2>
    <SearchBar v-model="text" label="Search apps, people or MCPs" :found="found.length" :total="known.length" />
    <div class="card overflow-hidden">
      <EmptyState
        v-if="!known.length"
        title="No apps yet"
        text="Copy the address of a public MCP and add it to your AI app. The app then appears here."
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
                ><span class="font-semibold">{{ c.name }}</span
                ><span class="block text-sm break-all text-muted">{{ c.userEmail }}</span></span
              >
            </td>
            <td class="td" data-l="Status"><StatusTag :state="c.status" /></td>
            <td class="td" data-l="Access">
              <span v-if="c.status === 'revoked'" class="text-muted">None while blocked</span
              ><span v-else
                ><AccessSummary :list="clientTools(c)" /><span v-if="personOf(c)" class="block text-sm text-muted"
                  >Follows {{ personOf(c)?.name ?? c.userEmail }}</span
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
  </section>

  <section class="card p-5" aria-label="Auto-approval">
    <BaseSwitch
      label="Auto-approval"
      hint="For apps that give up before you can approve them. It works only for apps that you sign in to as the owner. Turn it off right after the app is connected."
      :model-value="db.autoApproval.enabled"
      @update:model-value="auto"
    />
    <NoteBox v-if="db.autoApproval.enabled" tone="warn" class="mt-4"
      >On for {{ db.autoApproval.mcpIds?.map((id) => mcpOf(id)?.name).join(', ') ?? 'every public MCP' }}. New owner
      apps get access without a review.</NoteBox
    >
  </section>

  <BaseDialog
    v-model:open="autoOpen"
    title="Turn on auto-approval"
    description="Choose the MCP that you want to connect now. Apps that already wait must connect again."
  >
    <CheckList v-model="autoIds" :items="publicMcps" label="Search public MCPs" />
    <p v-if="autoError && !autoIds.length" role="alert" class="mt-2 text-sm text-bad">Choose at least one MCP.</p>
    <template #footer
      ><BaseButton @click="autoOpen = false">Cancel</BaseButton
      ><BaseButton variant="primary" @click="autoSave">Turn on</BaseButton></template
    >
  </BaseDialog>

  <BaseDialog
    v-if="app"
    v-model:open="open"
    sheet
    :title="
      personOf(app) ? `Access of ${app.name}` : approving ? `Approve ${app.name}?` : `Change access of ${app.name}`
    "
  >
    <template v-if="personOf(app)">
      <p class="mb-4">
        This app has the access of {{ personOf(app)?.name ?? app.userEmail }}. Change it on the
        <a href="#people" class="link">People</a> page.
      </p>
      <ToolSources :list="clientTools(app)" />
    </template>
    <div v-else class="grid gap-6">
      <template v-if="approving">
        <NoteBox tone="warn"
          >The app chose its own name, so the name proves nothing. Check the person and the return address.</NoteBox
        >
        <dl class="grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2">
          <dt class="text-muted">Person</dt>
          <dd class="break-all">
            {{ app.userEmail
            }}<span v-if="app.userEmail !== OWNER" class="block text-sm text-warn">Not on your people list</span>
          </dd>
          <dt class="text-muted">Returns to</dt>
          <dd>
            <code v-for="u in app.redirectUris" :key="u" class="block break-all">{{ u }}</code
            ><span v-if="!secure" class="block text-sm text-warn"
              >Not a public HTTPS address. This is normal for an app on your own computer.</span
            >
          </dd>
          <dt class="text-muted">Client ID</dt>
          <dd><code class="break-all">{{ app.clientId }}</code></dd>
        </dl>
      </template>
      <div>
        <h3 class="mb-2 font-semibold">What it may use</h3>
        <AccessPicker :key="app.id" v-model="grants" />
        <p v-if="error && !grants.length" role="alert" class="mt-2 text-sm text-bad">{{ error }}</p>
      </div>
      <BaseSwitch
        v-if="approving"
        v-model="remember"
        :disabled="!secure"
        label="Remember this app"
        :hint="
          secure
            ? 'For apps such as Gemini that register again each time. The Hub recognizes the person and the return addresses.'
            : 'Works only when every return address is a public HTTPS address.'
        "
      />
    </div>
    <template #footer>
      <BaseButton v-if="personOf(app)" @click="open = false">Close</BaseButton>
      <template v-else
        ><BaseButton v-if="app.status === 'pending'" variant="danger" class="mr-auto" @click="block(app)"
          >Block</BaseButton
        ><BaseButton @click="open = false">Cancel</BaseButton
        ><BaseButton variant="primary" @click="save">{{
          approving ? 'Approve app' : 'Save access'
        }}</BaseButton></template
      >
    </template>
  </BaseDialog>
</template>
