<script setup lang="ts">
import { changes } from '@exposemcp/console/data/source.ts';
import { configKey, db, relayOf, secretAddress, secretNames } from '@exposemcp/console/data/store.ts';
import type { Config, Mcp, Pair } from '@exposemcp/console/data/types.ts';
import { change, refreshLater } from '@exposemcp/console/lib/change.ts';
import { resourceNameError } from '@exposemcp/console/lib/names.ts';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import BaseSelect from '@exposemcp/console/ui/BaseSelect.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import SearchSelect from '@exposemcp/console/ui/SearchSelect.vue';
import { Plus, X } from '@lucide/vue';
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui';
import { computed, reactive, ref } from 'vue';
import { nameTaken } from './mcp-actions.ts';
import NoteBox from './NoteBox.vue';

/* Adds an MCP, or edits the one given. Mounted fresh each time it opens. */
const { mcp } = defineProps<{ mcp?: Mcp }>();
const open = defineModel<boolean>('open', { required: true });
const emit = defineEmits<{ done: [] }>();

/* The version that this form shows. The Hub refuses the change when somebody else saved a newer one. */
const shownMcp = mcp && { ...mcp };
const old = mcp?.config ?? undefined;
const known = old && !mcp?.hidden ? old : undefined;
/** Tells if the Hub can add MCPs on a Relay. */
const canUse = (level: string | null, status: string): boolean => status === 'online' && level !== 'off';
const f = reactive({
  relayId: mcp?.relayId ?? db.relays.find((r) => canUse(r.managementLevel, r.status))?.id ?? '',
  name: mcp?.name ?? '',
  kind: (old?.kind ?? 'url') as Config['kind'],
  url: known?.kind === 'url' ? known.url : '',
  type: known?.kind === 'url' ? known.type : ('http' as 'http' | 'sse'),
  headers: known?.kind === 'url' ? known.headers.map((h) => ({ ...h })) : ([] as Pair[]),
  command: known?.kind === 'command' ? known.command : '',
  args: known?.kind === 'command' ? known.args.join('\n') : '',
  env: known?.kind === 'command' ? known.env.map((e) => ({ ...e })) : ([] as Pair[]),
});
const secrets = reactive<Record<string, string>>({});
const tried = ref(false);

const relays = db.relays.map((r) => ({
  value: r.id,
  label: r.name,
  disabled: !canUse(r.managementLevel, r.status),
  hint:
    r.status === 'offline'
      ? 'Offline'
      : r.managementLevel === 'off'
        ? 'The Hub cannot add MCPs here'
        : r.managementLevel === 'url'
          ? 'MCPs with an address only'
          : 'Addresses and programs',
}));
const programAllowed = computed(() => relayOf(f.relayId)?.managementLevel === 'all');
const kind = computed<Config['kind']>(() => (programAllowed.value ? f.kind : 'url'));
const list = computed(() => (kind.value === 'url' ? f.headers : f.env));
/** Drops rows without a name. */
const pairs = (items: Pair[]): Pair[] =>
  items.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), value: p.value }));
const config = computed<Config>(() =>
  kind.value === 'url'
    ? { kind: 'url', url: f.url.trim(), type: f.type, headers: pairs(f.headers) }
    : {
        kind: 'command',
        command: f.command.trim(),
        args: f.args
          .split('\n')
          .map((a) => a.trim())
          .filter(Boolean),
        env: pairs(f.env),
      },
);
const names = computed(() => secretNames(config.value));
const changesTarget = computed(
  () => Boolean(mcp) && (mcp!.hidden || configKey(config.value) !== (old && configKey(old))),
);
/* Secrets are bound to the address, so a new address needs them again. */
const keepsSecrets = computed(() => known !== undefined && secretAddress(config.value) === secretAddress(known));
/** Tells if a secret needs a value now. */
const needsSecret = (name: string): boolean => !keepsSecrets.value || !mcp!.secretNames.includes(name);

// biome-ignore lint/suspicious/noTemplateCurlyInString: the text shows how to write a secret name
const SECRET_EXAMPLE = '${API_TOKEN}';
const SECRET_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key'];
const errors = computed(() => ({
  name: mcp
    ? ''
    : resourceNameError(f.name)
      ? resourceNameError(f.name)
      : nameTaken(f.name, f.relayId)
        ? 'Another MCP on this Relay already has this name.'
        : '',
  url:
    kind.value === 'url' && !/^https?:\/\/[^\s/@]+/.test(f.url.trim())
      ? 'Enter an address that starts with http:// or https://.'
      : '',
  command: kind.value === 'command' && !f.command.trim() ? 'Enter the program to start, such as uvx or npx.' : '',
  pairs:
    kind.value === 'url' &&
    f.headers.some((h) => SECRET_HEADERS.includes(h.name.trim().toLowerCase()) && !/\$\{\w+}/.test(h.value))
      ? // biome-ignore lint/suspicious/noTemplateCurlyInString: the text shows how to write a secret name
        'This header holds a secret. Write a name such as ${API_TOKEN} here, then enter the value below.'
      : '',
  secrets: names.value.some((n) => needsSecret(n) && !secrets[n]) ? 'Enter a value for each secret.' : '',
}));
const shown = computed(() => (tried.value ? errors.value : { name: '', url: '', command: '', pairs: '', secrets: '' }));

/** Checks the form and saves the MCP. */
async function save(): Promise<void> {
  tried.value = true;
  if (Object.values(errors.value).some(Boolean)) {
    return;
  }
  const typed = Object.fromEntries(names.value.map((name) => [name, secrets[name] ?? '']));
  if (mcp && shownMcp) {
    const hides = changesTarget.value && mcp.exposed;
    const isSaved = await change(
      () => changes().replaceConfiguration(shownMcp, config.value, typed),
      hides ? `${mcp.name} is saved and private. Check it, then make it public again.` : `${mcp.name} is saved`,
    );
    open.value = !isSaved;
    // Also after a problem, so the next form starts with what the Relay has.
    emit('done');
    refreshLater();
    return;
  }
  let id = '';
  const isSaved = await change(async () => {
    id = await changes().addMcp({ relayId: f.relayId, name: f.name, config: config.value, secrets: typed });
  }, `${f.name} is added and private`);
  if (isSaved) {
    open.value = false;
    location.hash = `mcp-${id}`;
    refreshLater();
  }
}
</script>

<template>
  <BaseDialog
    v-model:open="open"
    wide
    :title="mcp ? `Edit ${mcp.name}` : 'Add an MCP'"
    :description="
      mcp ? undefined : 'The Hub writes it into mcp.json on the Relay. It stays private until you make it public.'
    "
  >
    <form id="mcp-form" class="grid gap-5" novalidate @submit.prevent="save">
      <NoteBox v-if="mcp?.hidden"
        >This MCP was written on the Relay, so its values are hidden from the Hub. Enter the complete configuration. It
        replaces the old one.</NoteBox
      >
      <template v-if="!mcp">
        <FormField v-slot="{ id }" label="Relay"
          ><SearchSelect
            :id="id"
            v-model="f.relayId"
            label="Relay"
            search-label="Search Relays"
            :options="relays"
          /></FormField
        >
        <FormField
          v-slot="{ id, invalid, described }"
          label="Name"
          hint="Also used in its public address."
          :error="shown.name"
          ><input
            :id="id"
            v-model="f.name"
            class="field"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            :aria-invalid="invalid"
            :aria-describedby="described"
          ></FormField
        >
      </template>
      <fieldset v-if="!mcp">
        <legend class="mb-1.5 font-medium">How does the Relay reach it?</legend>
        <RadioGroupRoot v-model="f.kind" class="grid gap-2 sm:grid-cols-2" aria-label="How does the Relay reach it?">
          <RadioGroupItem
            v-for="k in [
              ['url', 'Address', 'It already runs and has a URL'],
              ['command', 'Program', programAllowed ? 'The Relay starts it' : 'Needs management level “all”'],
            ] as const"
            :key="k[0]"
            :value="k[0]"
            :disabled="k[0] === 'command' && !programAllowed"
            class="rounded-xl border border-control/60 px-4 py-3 text-left hover:bg-hover disabled:text-muted disabled:hover:bg-transparent"
            :class="kind === k[0] && 'border-fg ring-1 ring-fg'"
          >
            <span class="block font-medium">{{ k[1] }}</span><span class="block text-sm text-muted">{{ k[2] }}</span>
          </RadioGroupItem>
        </RadioGroupRoot>
      </fieldset>
      <template v-if="kind === 'url'">
        <FormField
          v-slot="{ id, invalid, described }"
          label="Address"
          hint="As the Relay sees it, for example http://127.0.0.1:3000/mcp"
          :error="shown.url"
          ><input
            :id="id"
            v-model="f.url"
            type="url"
            class="field font-mono"
            autocomplete="off"
            :aria-invalid="invalid"
            :aria-describedby="described"
          ></FormField
        >
        <FormField v-slot="{ id }" label="Transport"
          ><BaseSelect
            :id="id"
            v-model="f.type"
            :options="[
              { value: 'http', label: 'Streamable HTTP' },
              { value: 'sse', label: 'SSE (older servers)' },
            ]"
          /></FormField
        >
      </template>
      <template v-else>
        <NoteBox tone="warn"
          >This program runs as your user on the Relay. It can read your files and secrets. Add only code that you
          trust, and pin its version.</NoteBox
        >
        <FormField v-slot="{ id, invalid, described }" label="Program" :error="shown.command"
          ><input
            :id="id"
            v-model="f.command"
            class="field font-mono"
            autocomplete="off"
            :aria-invalid="invalid"
            :aria-describedby="described"
          ></FormField
        >
        <FormField
          v-slot="{ id, described }"
          label="Arguments"
          hint="One per line, for example mcp-server-time==2025.8.4"
          ><textarea
            :id="id"
            v-model="f.args"
            rows="3"
            class="field h-auto py-2 font-mono md:h-auto"
            :aria-describedby="described"
          /></FormField
        >
      </template>
      <fieldset>
        <legend class="font-medium">{{ kind === 'url' ? 'Headers' : 'Variables' }}</legend>
        <p class="mt-0.5 mb-2 text-sm text-muted">
          The Hub can read these values. For a secret, write a name such as <code>{{ SECRET_EXAMPLE }}</code>.
        </p>
        <div
          v-for="(p, i) in list"
          :key="i"
          class="mb-2 grid grid-cols-[minmax(0,1fr)_44px] gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_40px]"
        >
          <input v-model="p.name" class="field font-mono" :aria-label="`Name ${i + 1}`" placeholder="Name">
          <input
            v-model="p.value"
            class="field col-start-1 font-mono sm:col-start-auto"
            :aria-label="`Value ${i + 1}`"
            placeholder="Value"
          >
          <BaseButton
            variant="ghost"
            size="icon"
            class="col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto"
            :aria-label="`Remove row ${i + 1}`"
            @click="list.splice(i, 1)"
            ><X class="size-4" aria-hidden="true" /></BaseButton
          >
        </div>
        <p v-if="shown.pairs" class="mb-2 text-sm text-bad">{{ shown.pairs }}</p>
        <BaseButton size="sm" @click="list.push({ name: '', value: '' })"
          ><Plus class="size-4" aria-hidden="true" />{{ kind === 'url' ? 'Add header' : 'Add variable' }}</BaseButton
        >
      </fieldset>
      <fieldset v-if="names.length" class="rounded-xl bg-side p-4">
        <legend class="float-left w-full font-medium">Secrets</legend>
        <p class="clear-both mb-3 text-sm text-muted">
          Encrypted in this browser for {{ relayOf(f.relayId)?.name }}. The Hub never sees or saves them.
        </p>
        <div class="grid gap-3">
          <FormField
            v-for="n in names"
            :key="n"
            v-slot="{ id }"
            :label="n"
            :hint="needsSecret(n) ? undefined : 'Leave empty to keep the current value.'"
            ><input
              :id="id"
              v-model="secrets[n]"
              type="password"
              class="field"
              autocomplete="off"
              :aria-invalid="Boolean(shown.secrets) && needsSecret(n) && !secrets[n]"
            ></FormField
          >
        </div>
        <p v-if="shown.secrets" class="mt-2 text-sm text-bad">{{ shown.secrets }}</p>
      </fieldset>
      <NoteBox v-if="mcp?.exposed && changesTarget" tone="warn"
        >Saving makes {{ mcp.name }} private, because its address or program changes. Check it, then make it public
        again.</NoteBox
      >
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="mcp-form">{{
        mcp ? 'Save changes' : 'Add MCP'
      }}</BaseButton></template
    >
  </BaseDialog>
</template>
