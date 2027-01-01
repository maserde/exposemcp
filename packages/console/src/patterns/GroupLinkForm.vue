<script setup lang="ts">
import { changes } from '@exposemcp/console/data/source.ts';
import { domain, hostnameTaken, linkUrlOf, mcpOf, prefixOf, toolsOf } from '@exposemcp/console/data/store.ts';
import type { McpToolGroup } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import {
  linkToolName,
  longNames,
  MAX_TOOL_NAME_CHARS,
  nameError,
  repeated,
} from '@exposemcp/console/lib/group-link.ts';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import BaseDialog from '@exposemcp/console/ui/BaseDialog.vue';
import BaseSwitch from '@exposemcp/console/ui/BaseSwitch.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import FormField from '@exposemcp/console/ui/FormField.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { computed, reactive, ref } from 'vue';
import NoteBox from './NoteBox.vue';

const HOSTNAME_START = 'mcp-';
/* The form reads the group once. The parent sets a new key each time it opens. */
const { group } = defineProps<{ group: McpToolGroup }>();
const open = defineModel<boolean>('open', { required: true });
const f = reactive({
  enabled: group.link.enabled,
  slug: group.link.hostname?.split('.')[0]?.slice(HOSTNAME_START.length) ?? group.name,
  prefixes: Object.fromEntries(group.access.map((a) => [a.mcpId, prefixOf(group, a.mcpId)])),
});
const tried = ref(false);
/* The Hub changes the address only while the saved link is off. */
const isAddressFixed = group.link.enabled;
const savedUrl = computed(() => linkUrlOf(group));
const hostname = computed(() => `${HOSTNAME_START}${f.slug.trim()}.${domain()}`);

const members = computed(() =>
  group.access.flatMap((a) => {
    const mcp = mcpOf(a.mcpId);
    return mcp ? [{ mcp, toolIds: a.toolIds, prefix: (f.prefixes[a.mcpId] ?? '').trim() }] : [];
  }),
);
/** Returns the names of the given tools of an MCP. */
const toolsIn = (ids: string[], mcpId: string): string[] =>
  toolsOf(mcpId)
    .filter((t) => ids.includes(t.id))
    .map((t) => t.name);
const slugError = computed(
  () =>
    nameError(f.slug.trim()) ||
    (hostnameTaken(hostname.value, group.id) ? 'Another MCP or group uses this address.' : ''),
);
/** Returns the problem of each prefix. Equal prefixes matter only while the link is on. */
const prefixErrors = computed(() => {
  const twice = f.enabled ? repeated(members.value.map((m) => m.prefix)) : [];
  return Object.fromEntries(
    members.value.map((m) => [
      m.mcp.id,
      nameError(m.prefix) || (twice.includes(m.prefix) ? 'Another MCP in this group has this prefix.' : ''),
    ]),
  );
});
const warnings = computed(() => {
  const list: string[] = [];
  const hidden = members.value.filter((m) => !m.mcp.exposed).map((m) => m.mcp.name);
  const shown = members.value.filter((m) => m.mcp.exposed);
  const long = longNames(shown.flatMap((m) => toolsIn(m.toolIds, m.mcp.id).map((t) => linkToolName(m.prefix, t))));
  if (hidden.length) {
    list.push(`The link leaves out private MCPs: ${hidden.join(', ')}.`);
  }
  if (long.length) {
    list.push(
      `Some AI apps refuse tool names with more than ${MAX_TOOL_NAME_CHARS} characters. Use a shorter prefix for: ${long.join(', ')}.`,
    );
  }
  if (shown.length > 1) {
    list.push(
      'This group has more than one MCP. Text from one can mislead an AI app into using a tool of another. Keep the group small.',
    );
  }
  return list;
});

/** Checks the form and saves the link with its prefixes. */
async function save(): Promise<void> {
  tried.value = true;
  const hasErrors = Boolean(slugError.value) || Object.values(prefixErrors.value).some(Boolean);
  if (hasErrors) {
    return;
  }
  const needsAddress = f.enabled || group.link.hostname !== null || f.slug.trim() !== group.name;
  const slug = needsAddress && !isAddressFixed ? f.slug.trim() : undefined;
  const prefixes = members.value.map((m) => ({
    mcpId: m.mcp.id,
    prefix: m.prefix === m.mcp.name ? null : m.prefix,
  }));
  const isTurnedOff = group.link.enabled && !f.enabled;
  const isTurnedOn = !group.link.enabled && f.enabled;
  const done = isTurnedOff
    ? `Group link of ${group.name} is off`
    : isTurnedOn
      ? `Group link of ${group.name} is on`
      : 'Group link is saved';
  const undo = (): void => void change(() => changes().saveGroupLink(group, { enabled: true, prefixes }));
  const isSaved = await change(
    () => changes().saveGroupLink(group, { enabled: f.enabled, slug, prefixes }),
    done,
    isTurnedOff ? { undo } : {},
  );
  open.value = !isSaved;
}
</script>

<template>
  <BaseDialog
    v-model:open="open"
    sheet
    :title="`Group link of ${group.name}`"
    description="One address for all tools of this group. People add it once and sign in once."
  >
    <form id="link-form" class="grid gap-6" novalidate @submit.prevent="save">
      <BaseSwitch
        v-model="f.enabled"
        label="Group link"
        :hint="
          isAddressFixed
            ? 'Turning it off stops the address at once. The group, all access and the address are kept.'
            : 'It gives nobody new access: callers see only tools that they may use. Your own apps get this group after you click Allow.'
        "
      />
      <div v-if="isAddressFixed && savedUrl">
        <h3 class="mb-1.5 font-medium">Address</h3>
        <CopyField :value="savedUrl" label="address of the group link" />
        <p class="mt-1.5 text-sm text-muted">To change it, turn the link off and save first.</p>
      </div>
      <FormField
        v-else
        v-slot="{ id, invalid, described }"
        label="Name in the address"
        :error="tried ? slugError : ''"
        :hint="`https://${hostname}/mcp`"
        ><input
          :id="id"
          v-model="f.slug"
          class="field font-mono"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="invalid"
          :aria-describedby="described"
        ></FormField
      >
      <div>
        <h3 class="font-semibold">Prefixes</h3>
        <p class="mb-3 text-sm text-muted">
          Each tool name starts with the prefix of its MCP. A prefix counts only in this link.
        </p>
        <p v-if="!members.length" class="text-muted">This group has no MCPs yet.</p>
        <ul v-else class="divide-y divide-line rounded-xl border border-line">
          <li v-for="m in members" :key="m.mcp.id" class="p-4">
            <div v-if="!m.mcp.exposed || m.mcp.status === 'offline'" class="mb-2 flex flex-wrap gap-2">
              <StatusTag v-if="!m.mcp.exposed" state="private" /><StatusTag
                v-if="m.mcp.status === 'offline'"
                state="offline"
              />
            </div>
            <FormField
              v-slot="{ id, invalid, described }"
              :label="m.mcp.name"
              :error="tried ? prefixErrors[m.mcp.id] : ''"
              :hint="`Example: ${linkToolName(m.prefix, toolsIn(m.toolIds, m.mcp.id)[0] ?? 'tool')}`"
              ><input
                :id="id"
                v-model="f.prefixes[m.mcp.id]"
                class="field font-mono"
                autocomplete="off"
                spellcheck="false"
                :aria-invalid="invalid"
                :aria-describedby="described"
              ></FormField
            >
          </li>
        </ul>
      </div>
      <NoteBox v-if="f.enabled && warnings.length" tone="warn"
        ><ul class="grid gap-2">
          <li v-for="w in warnings" :key="w" class="[overflow-wrap:anywhere]">{{ w }}</li>
        </ul></NoteBox
      >
    </form>
    <template #footer
      ><BaseButton @click="open = false">Cancel</BaseButton
      ><BaseButton variant="primary" type="submit" form="link-form">Save link</BaseButton></template
    >
  </BaseDialog>
</template>
