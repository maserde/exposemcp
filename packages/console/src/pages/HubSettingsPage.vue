<script setup lang="ts">
import { source } from '@exposemcp/console/data/source.ts';
import { brokenAddresses, db, domain, hub } from '@exposemcp/console/data/store.ts';
import type { Integration } from '@exposemcp/console/data/types.ts';
import { confirm, plural, toast } from '@exposemcp/console/lib/ui.ts';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import BaseTabs from '@exposemcp/console/ui/BaseTabs.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { TabsContent } from 'reka-ui';
import { computed, reactive, ref } from 'vue';

type Name = 'workos' | 'cloudflare' | 'loki';
const tab = ref('integrations');
const open = ref(false);
const which = ref<Name>('workos');
const tried = ref(false);
const providerTitles = { workos: 'WorkOS', keycloak: 'Keycloak', oidc: 'Your own login service' };
/** Finds an integration that is connected. */
const connected = (name: Integration['name']): Integration | undefined =>
  db.integrations.find((i) => i.name === name && i.configured);
const provider = computed(() => {
  const name = (['workos', 'keycloak', 'oidc'] as const).find(connected);
  const settings = name && connected(name)?.settings;
  return name ? { name, title: providerTitles[name], address: settings?.authkitUrl ?? settings?.issuerUrl } : undefined;
});
const loki = computed(() => connected('loki')?.settings);
/** Saves the settings of an integration in the prototype. */
function put(name: Name, settings: Integration['settings']): void {
  const others = db.integrations.filter((i) => i.name !== name);
  db.integrations = [...others, { name, configured: settings !== null, settings }];
}
const f = reactive({ a: '', b: '', c: '', secret: '' });
const titles = { workos: 'WorkOS', cloudflare: 'Cloudflare', loki: 'Loki' };
const types = {
  tunnel: 'Tunnel',
  dns_record: 'DNS record',
  oauth_resource: 'Login resource',
  redirect_uri: 'Redirect address',
};
/** Tells if a text is an HTTP address. */
const isUrl = (v: string): boolean => /^https?:\/\/\S+$/.test(v.trim());

/** Opens the settings of an integration. */
function edit(name: Name): void {
  which.value = name;
  tried.value = false;
  const workos = connected('workos')?.settings;
  Object.assign(f, {
    a: name === 'workos' ? (workos?.clientId ?? '') : name === 'loki' ? (loki.value?.url ?? '') : '',
    b: name === 'workos' ? (workos?.authkitUrl ?? '') : (loki.value?.username ?? ''),
    c: loki.value?.tenantId ?? '',
    secret: '',
  });
  open.value = true;
}
/** Returns the problem of each field. */
const errors = (): Record<string, string> => ({
  a:
    which.value === 'workos'
      ? f.a.trim()
        ? ''
        : 'Enter the client ID.'
      : which.value === 'loki' && !isUrl(f.a)
        ? 'Enter an address that starts with http:// or https://.'
        : '',
  b: which.value === 'workos' && !isUrl(f.b) ? 'Enter the full AuthKit address.' : '',
  secret: which.value === 'cloudflare' && !f.secret ? 'Enter the API token.' : '',
});
/** Checks and saves the integration. */
function save(): void {
  tried.value = true;
  if (Object.values(errors()).some(Boolean)) {
    return;
  }
  if (which.value === 'workos') {
    put('workos', { clientId: f.a.trim(), authkitUrl: f.b.trim() });
  }
  if (which.value === 'loki') {
    put('loki', { url: f.a.trim(), username: f.b.trim(), tenantId: f.c.trim() });
  }
  open.value = false;
  toast(`${titles[which.value]} is saved`);
}
/** Asks, then disconnects the integration. */
function disconnect(): void {
  confirm({
    title: 'Stop sending logs to Loki?',
    body: 'Logs that are already in Loki stay there. The Hub keeps its own logs.',
    action: 'Disconnect',
    danger: true,
    run: () => {
      put('loki', null);
      toast('Loki is disconnected');
    },
  });
}
/** Repairs all public addresses. */
function repair(): void {
  const n = brokenAddresses.value.length;
  for (const a of db.addresses) {
    a.status = 'ok';
  }
  toast(`${plural(n, 'address', 'addresses')} repaired`);
}
/** Asks, then replaces the key of the Hub. */
function rotate(): void {
  confirm({
    title: 'Replace the key of the Hub?',
    body: 'The old key signs the new one, so your Relays accept it and need no new pairing. If the key was stolen, use the recovery steps in the manual instead.',
    action: 'Replace key',
    run: () => toast('The Hub has a new key'),
  });
}
const cli = [
  [
    'Back up everything',
    'Writes an encrypted file. Keep it and its password away from this machine.',
    'docker compose exec hub hub backup export',
  ],
  [
    'Restore a backup',
    'Stop the Hub first. Access that you revoked later can come back, so check it after.',
    'docker compose run --rm hub hub backup restore /data/backups/restore.age',
  ],
  [
    'Find a request in the logs',
    'Use the request ID from the activity list.',
    'docker compose exec hub hub logs --request REQUEST_ID',
  ],
] as const;
</script>

<template>
  <PageHeader title="Settings" />
  <BaseTabs
    v-model="tab"
    label="Hub settings"
    :tabs="[
      { value: 'integrations', label: 'Integrations' },
      { value: 'addresses', label: 'Public addresses' },
      { value: 'security', label: hub.canChange ? 'Key and backup' : 'Backup' },
    ]"
  >
    <TabsContent value="integrations">
      <ul class="card divide-y divide-line">
        <li class="flex flex-wrap items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <h2 class="font-semibold">{{ provider?.title ?? 'Login provider' }}</h2>
            <p class="text-muted">Checks who a person is. <code class="break-all">{{ provider?.address }}</code></p>
          </div>
          <div class="flex items-center gap-3">
            <StatusTag
              :state="provider ? 'active' : 'missing'"
              :label="provider ? 'Connected' : 'Not connected'"
            /><BaseButton v-if="hub.canChange" aria-label="Change WorkOS" @click="edit('workos')">Change</BaseButton>
          </div>
        </li>
        <li class="flex flex-wrap items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <h2 class="font-semibold">Cloudflare</h2>
            <p class="text-muted">Creates the tunnel and DNS records for <code>{{ domain() }}</code></p>
          </div>
          <div class="flex items-center gap-3">
            <StatusTag
              :state="connected('cloudflare') ? 'active' : 'missing'"
              :label="connected('cloudflare') ? 'Connected' : 'Not connected'"
            /><BaseButton v-if="hub.canChange" aria-label="Change Cloudflare" @click="edit('cloudflare')"
              >Change</BaseButton
            >
          </div>
        </li>
        <li class="flex flex-wrap items-center justify-between gap-4 p-5">
          <div class="min-w-0">
            <h2 class="font-semibold">Loki</h2>
            <p class="text-muted">
              Optional. Sends the logs of the Hub to your own Loki.
              <code v-if="loki" class="break-all">{{ loki.url }}</code>
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <template v-if="loki"
              ><StatusTag state="active" label="Connected" /><BaseButton
                v-if="hub.canChange"
                variant="danger"
                aria-label="Disconnect Loki"
                @click="disconnect"
                >Disconnect</BaseButton
              ></template
            ><span v-else-if="!hub.canChange" class="text-muted">Not connected</span
            ><BaseButton
              v-if="hub.canChange"
              :aria-label="loki ? 'Change Loki' : 'Connect Loki'"
              @click="edit('loki')"
              >{{
                loki ? 'Change' : 'Connect'
              }}</BaseButton
            >
          </div>
        </li>
      </ul>
    </TabsContent>
    <TabsContent value="addresses">
      <NoteBox v-if="brokenAddresses.length" tone="bad" class="mb-4"
        ><div class="flex flex-wrap items-center justify-between gap-3">
          <p>
            <strong>{{ plural(brokenAddresses.length, 'address needs', 'addresses need') }} repair.</strong> Apps may
            not reach those MCPs until then.
          </p>
          <BaseButton v-if="hub.canChange" size="sm" @click="repair">Repair now</BaseButton>
        </div></NoteBox
      >
      <p v-else-if="hub.addressCheck === 'done'" class="mb-4 text-muted">Every public address works.</p>
      <NoteBox v-if="hub.addressCheck === 'failed'" tone="bad" class="mb-4" role="alert"
        ><div class="flex flex-wrap items-center justify-between gap-3">
          <p>The public addresses could not be checked. {{ hub.addressProblem }}</p>
          <BaseButton size="sm" @click="source().refresh()">Try again</BaseButton>
        </div></NoteBox
      >
      <p v-else-if="hub.addressCheck !== 'done' && !db.addresses.length" role="status" class="text-muted">
        Checking the public addresses…
      </p>
      <div v-if="db.addresses.length" class="card overflow-hidden">
        <table class="table">
          <thead>
            <tr>
              <th class="th">Name</th>
              <th class="th">Type</th>
              <th class="th">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="a in db.addresses" :key="a.type + a.name">
              <td class="td">
                <span
                  ><code class="break-all">{{ a.name }}</code
                  ><span v-if="a.error" class="block text-sm break-words text-bad">{{ a.error }}</span></span
                >
              </td>
              <td class="td" data-l="Type">{{ types[a.type] }}</td>
              <td class="td" data-l="Status"><StatusTag :state="a.status" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </TabsContent>
    <TabsContent value="security" class="grid gap-4">
      <div v-if="hub.canChange" class="card flex flex-wrap items-center justify-between gap-4 p-5">
        <div class="min-w-0">
          <h2 class="font-semibold">Key of the Hub</h2>
          <p class="max-w-[60ch] text-muted">Your Relays use it to check that they talk to the right Hub.</p>
        </div>
        <BaseButton @click="rotate">Replace key</BaseButton>
      </div>
      <div class="card p-5">
        <h2 class="font-semibold">Only in the terminal</h2>
        <p class="mb-5 max-w-[66ch] text-muted">The console cannot do these yet. Run them on the Hub host.</p>
        <div class="grid gap-5">
          <div v-for="c in cli" :key="c[0]">
            <h3 class="font-medium">{{ c[0] }}</h3>
            <p class="mb-2 text-sm text-muted">{{ c[1] }}</p>
            <CopyField :value="c[2]" label="command" />
          </div>
        </div>
      </div>
    </TabsContent>
  </BaseTabs>
  <BaseDialog v-model:open="open" :title="`${titles[which]} settings`">
    <form id="integration-form" class="grid gap-5" novalidate @submit.prevent="save">
      <template v-if="which === 'workos'">
        <NoteBox tone="warn"
          >Wrong values here can lock everyone out, including you. The Hub checks them before it saves.</NoteBox
        >
        <FormField v-slot="{ id, invalid }" label="Client ID" :error="tried ? errors().a : ''"
          ><input :id="id" v-model="f.a" class="field font-mono" :aria-invalid="invalid"></FormField
        >
        <FormField v-slot="{ id, invalid }" label="AuthKit address" :error="tried ? errors().b : ''"
          ><input :id="id" v-model="f.b" type="url" class="field font-mono" :aria-invalid="invalid"></FormField
        >
        <FormField v-slot="{ id }" label="API key" hint="Leave empty to keep the current key."
          ><input :id="id" v-model="f.secret" type="password" class="field" autocomplete="off"></FormField
        >
      </template>
      <FormField
        v-else-if="which === 'cloudflare'"
        v-slot="{ id, invalid }"
        label="API token"
        hint="Needs edit rights for Cloudflare Tunnel and DNS, and read rights for the zone."
        :error="tried ? errors().secret : ''"
        ><input
          :id="id"
          v-model="f.secret"
          type="password"
          class="field"
          autocomplete="off"
          :aria-invalid="invalid"
        ></FormField
      >
      <template v-else>
        <FormField v-slot="{ id, invalid }" label="Address" :error="tried ? errors().a : ''"
          ><input :id="id" v-model="f.a" type="url" class="field font-mono" :aria-invalid="invalid"></FormField
        >
        <FormField v-slot="{ id }" label="Username (optional)"
          ><input :id="id" v-model="f.b" class="field" autocomplete="off"></FormField
        >
        <FormField v-slot="{ id }" label="Password (optional)"
          ><input :id="id" v-model="f.secret" type="password" class="field" autocomplete="off"></FormField
        >
        <FormField v-slot="{ id }" label="Tenant (optional)"
          ><input :id="id" v-model="f.c" class="field" autocomplete="off"></FormField
        >
      </template>
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="integration-form">Save</BaseButton></template
    >
  </BaseDialog>
</template>
