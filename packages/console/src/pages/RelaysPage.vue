<script setup lang="ts">
import { changes, source } from '@exposemcp/console/data/source.ts';
import { can, db, hub } from '@exposemcp/console/data/store.ts';
import type { Relay } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { resourceNameError } from '@exposemcp/console/lib/names.ts';
import { ago, confirm, plural } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import RowMenu, { type MenuItem } from '@exposemcp/console/ui/RowMenu.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { Plus } from '@lucide/vue';
import { ref, watch } from 'vue';

const levels = {
  off: ['Off', 'The Hub cannot change its MCPs'],
  url: ['Addresses', 'The Hub can add and change MCPs with an address'],
  all: ['Everything', 'The Hub can also start programs on this machine'],
};
const { text, found } = useFilter(
  () => db.relays,
  (r) =>
    `${r.name} ${db.mcps
      .filter((m) => m.relayId === r.id)
      .map((m) => m.name)
      .join(' ')}`,
);
const creating = ref(false);
const name = ref('');
const error = ref('');
const token = ref('');
const pairing = ref(false);
const relay = ref<Relay>();
const levelOpen = ref(false);

/** Creates a pairing token and shows it. */
const showToken = (r: Relay): Promise<boolean> =>
  change(async () => {
    token.value = await changes().pairingToken(r.id);
    relay.value = r;
    pairing.value = true;
  });
/** Checks the name and adds a Relay. */
async function create(): Promise<void> {
  const wanted = name.value.trim();
  error.value =
    resourceNameError(wanted) ||
    (db.relays.some((r) => r.name === wanted) ? 'Another Relay already has this name.' : '');
  if (error.value) {
    return;
  }
  let id = '';
  const isSaved = await change(async () => {
    id = await changes().addRelay(wanted);
  });
  const added = db.relays.find((r) => r.id === id);
  if (isSaved) {
    creating.value = false;
  }
  if (added) {
    await showToken(added);
  }
}
/* The Relay can be paired when this window closes. */
watch(pairing, (isOpen) => {
  if (!isOpen) {
    token.value = '';
    void source().refresh();
  }
});
/** Asks, then removes a Relay with its MCPs. */
function remove(r: Relay): void {
  const mcps = db.mcps.filter((m) => m.relayId === r.id);
  confirm({
    title: `Remove Relay ${r.name}?`,
    body: `${mcps.length ? `${plural(mcps.length, 'MCP')} (${mcps.map((m) => m.name).join(', ')}) and all access to them are deleted too. ` : ''}This cannot be undone.`,
    action: 'Remove Relay',
    danger: true,
    run: () => change(() => changes().removeRelay(r), `Relay ${r.name} is removed`),
  });
}
/** Asks before a paired Relay is paired again. */
function askNewToken(r: Relay): void {
  confirm({
    title: `Pair ${r.name} again?`,
    body: 'Use this after a lost key or a new machine. Pairing again sets its management level to off.',
    action: 'Create token',
    run: () => showToken(r),
  });
}
/** Opens an empty form for a new Relay. */
const startCreate = (): void => {
  name.value = '';
  error.value = '';
  creating.value = true;
};
/** Returns the actions that are possible for a Relay now. */
const menuOf = (r: Relay): MenuItem[] =>
  !can('relays.manage')
    ? []
    : [
        {
          label: r.pairedAt ? 'Pair again' : 'New pairing token',
          run: () => (r.pairedAt ? askNewToken(r) : void showToken(r)),
        },
        { label: 'Remove', danger: true, run: () => remove(r) },
      ];
</script>

<template>
  <PageHeader
    title="Relays"
    text="A Relay runs on the machine that can reach your MCPs. It connects out to the Hub, so that machine needs no open port."
    ><BaseButton v-if="can('relays.manage')" variant="primary" @click="startCreate"
      ><Plus class="size-4" aria-hidden="true" />Add Relay</BaseButton
    ></PageHeader
  >
  <EmptyState
    v-if="!db.relays.length"
    class="card"
    title="No Relays yet"
    text="Add a Relay to connect the machine where your MCPs run."
    ><BaseButton v-if="can('relays.manage')" @click="startCreate">Add Relay</BaseButton></EmptyState
  >
  <SearchBar v-model="text" label="Search Relays or MCPs" :found="found.length" :total="db.relays.length" />
  <NoMatch v-if="db.relays.length && !found.length" v-model="text" class="card" />
  <ul class="grid gap-4 lg:grid-cols-2">
    <li v-for="r in found" :key="r.id" class="card p-5">
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <h2 class="text-lg font-semibold break-words">{{ r.name }}</h2>
          <p class="text-sm text-muted">{{ r.pairedAt ? `Paired ${ago(r.pairedAt)}` : 'Not paired yet' }}</p>
        </div>
        <StatusTag v-if="r.pairedAt" :state="r.status" /><StatusTag
          v-else
          state="pending"
          label="Waiting for pairing"
        />
        <RowMenu class="-mt-2 -mr-2" :label="`Actions for ${r.name}`" :items="menuOf(r)" />
      </div>
      <dl class="mt-4 grid gap-3 border-t border-line pt-4">
        <div>
          <dt class="eyebrow">What the Hub can manage</dt>
          <dd v-if="r.managementLevel">
            <span class="font-medium">{{ levels[r.managementLevel][0] }}.</span> {{ levels[r.managementLevel][1] }}.
            <button
              type="button"
              class="link min-h-6"
              @click="
                relay = r;
                levelOpen = true;
              "
            >
              How to change
            </button>
          </dd>
          <dd v-else>Known when the Relay is online</dd>
        </div>
        <div>
          <dt class="eyebrow">MCPs</dt>
          <dd class="flex flex-wrap gap-x-3">
            <a
              v-for="m in db.mcps.filter((x) => x.relayId === r.id)"
              :key="m.id"
              :href="`#mcp-${m.id}`"
              class="link inline-flex min-h-6 items-center"
              >{{
                m.name
              }}</a
            ><span v-if="!db.mcps.some((x) => x.relayId === r.id)">None</span>
          </dd>
        </div>
      </dl>
    </li>
  </ul>

  <BaseDialog
    v-model:open="creating"
    title="Add a Relay"
    description="Give it a name. You then get a pairing token for that machine."
  >
    <form id="relay-form" novalidate @submit.prevent="create">
      <FormField
        v-slot="{ id, invalid, described }"
        label="Name"
        hint="Lowercase letters, numbers and dashes, such as home-server"
        :error="error"
        ><input
          :id="id"
          v-model="name"
          class="field"
          autocomplete="off"
          :aria-invalid="invalid"
          :aria-describedby="described"
        ></FormField
      >
    </form>
    <template #footer
      ><BaseButton @click="creating = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="relay-form">Create token</BaseButton></template
    >
  </BaseDialog>

  <BaseDialog
    v-model:open="pairing"
    wide
    :title="`Pair ${relay?.name}`"
    description="Do this on the machine of the Relay. It needs Node.js 24 or later."
  >
    <ol class="grid list-decimal gap-5 pl-5 marker:font-semibold">
      <li>
        <p class="mb-2">Run this command.</p>
        <CopyField :value="`npx @exposemcp/relay pair ${hub.address}`" label="pair command" />
      </li>
      <li>
        <p class="mb-2">Paste this token when it asks. It works once, for 15 minutes.</p>
        <CopyField :value="token" label="token" />
      </li>
      <li>
        <p class="mb-2">Start the Relay.</p>
        <CopyField value="npx @exposemcp/relay start" label="start command" />
      </li>
    </ol>
    <NoteBox tone="warn" class="mt-5"
      >You cannot see this token again after you close this window. You can always create a new one.</NoteBox
    >
    <template #footer><BaseButton variant="primary" @click="pairing = false">I saved the token</BaseButton></template>
  </BaseDialog>

  <BaseDialog
    v-model:open="levelOpen"
    wide
    :title="`What the Hub can manage on ${relay?.name}`"
    description="Only someone on that machine can change this. The Hub can never raise its own rights."
  >
    <div class="grid gap-5">
      <div>
        <p class="font-medium">Off</p>
        <p class="mb-2 text-muted">The Hub can only call the MCPs that you wrote into mcp.json.</p>
        <CopyField value="npx @exposemcp/relay management off" label="command" />
      </div>
      <div>
        <p class="font-medium">Addresses</p>
        <p class="mb-2 text-muted">
          The Hub can add MCPs with a URL. Whoever controls the Hub can reach addresses in the network of the Relay.
        </p>
        <CopyField value="npx @exposemcp/relay management url" label="command" />
      </div>
      <div>
        <p class="font-medium">Everything</p>
        <p class="mb-2 text-bad">
          Whoever controls the Hub can run programs as your user, and read all your files and secrets on that machine.
        </p>
        <CopyField value="npx @exposemcp/relay management all" label="command" />
      </div>
    </div>
  </BaseDialog>
</template>
