<script setup lang="ts">
import { db, relayOf, toolsOf } from '@exposemcp/console/data/store.ts';
import type { Grant, Mcp, Tool } from '@exposemcp/console/data/types.ts';
import { matches, useSearch } from '@exposemcp/console/lib/use-search.ts';
import BaseCheckbox from '@exposemcp/console/ui/BaseCheckbox.vue';
import BaseSwitch from '@exposemcp/console/ui/BaseSwitch.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { ChevronDown } from '@lucide/vue';
import { AccordionContent, AccordionHeader, AccordionItem, AccordionRoot, AccordionTrigger } from 'reka-ui';
import { computed } from 'vue';
import SearchList from './SearchList.vue';

const grants = defineModel<Grant[]>({ required: true });
const opened = grants.value.length === 1 ? grants.value[0]!.mcpId : undefined;

/** Finds the chosen access to an MCP. */
const find = (id: string): Grant | undefined => grants.value.find((g) => g.mcpId === id);
/** Tells if a tool is chosen. */
const has = (mcpId: string, toolId: string): boolean => find(mcpId)?.toolIds.includes(toolId) ?? false;

/** Changes the access to one MCP, and drops it when no tool is left. */
function put(mcpId: string, change: Partial<Grant>): void {
  const next = { includeFutureTools: false, toolIds: [], ...find(mcpId), ...change, mcpId };
  const others = grants.value.filter((g) => g.mcpId !== mcpId);
  grants.value = next.toolIds.length ? [...others, next] : others;
}
/** Tells if all, some or no tools of an MCP are chosen. */
function state(mcpId: string): boolean | 'indeterminate' {
  const n = find(mcpId)?.toolIds.length ?? 0;
  return n === 0 ? false : n === toolsOf(mcpId).length ? true : 'indeterminate';
}
/** Chooses all tools of an MCP, or none. */
const toggleAll = (mcpId: string): void =>
  put(mcpId, { toolIds: state(mcpId) === true ? [] : toolsOf(mcpId).map((t) => t.id) });
/** Chooses one tool, or clears it. */
const toggle = (mcpId: string, toolId: string): void => {
  const ids = find(mcpId)?.toolIds ?? [];
  put(mcpId, { toolIds: ids.includes(toolId) ? ids.filter((t) => t !== toolId) : [...ids, toolId] });
};

const mcps = computed(() => db.mcps.filter((m) => !m.uninstalled));
const selected = computed(() => grants.value.map((g) => g.mcpId));
/** Returns the text that describes an MCP in a search. */
const about = (m: Mcp): string => `${m.name} ${relayOf(m.relayId)?.name ?? ''}`;
const { text, only, found } = useSearch(
  mcps,
  (m) =>
    `${about(m)} ${toolsOf(m.id)
      .map((t) => t.name)
      .join(' ')}`,
  selected,
);
/* Set only when the search found tools, not the MCP itself. */
const hits = (m: Mcp): Tool[] | null => {
  const q = text.value.trim();
  if (!q || matches(about(m), q)) {
    return null;
  }
  const list = toolsOf(m.id).filter((t) => matches(`${about(m)} ${t.name}`, q));
  return list.length ? list : null;
};
</script>

<template>
  <SearchList
    v-model:text="text"
    v-model:only="only"
    label="Search MCPs and tools"
    :found="found.length"
    :total="mcps.length"
    :selected="selected.length"
  >
    <AccordionRoot type="single" collapsible :default-value="opened" class="divide-y divide-line">
      <AccordionItem v-for="m in found" :key="m.id" :value="m.id">
        <div class="flex items-center gap-3 pl-4">
          <BaseCheckbox
            :model-value="state(m.id)"
            :label="`All tools of ${m.name}`"
            @update:model-value="toggleAll(m.id)"
          />
          <AccordionHeader as="h3" class="min-w-0 flex-1">
            <AccordionTrigger
              class="group flex min-h-13 w-full items-center gap-3 rounded-lg py-2 pr-4 text-left -outline-offset-2"
            >
              <span class="min-w-0 flex-1"
                ><span class="block font-medium break-words">{{ m.name }}</span
                ><span class="block text-[13px] text-muted"
                  >{{ relayOf(m.relayId)?.name }}<template v-if="!m.exposed">, private</template></span
                ><span v-if="hits(m)" class="block text-[13px] break-words"
                  >Found:
                  {{
                    hits(m)!
                      .map((t) => t.name)
                      .join(', ')
                  }}</span
                ></span
              >
              <span class="text-sm text-muted tabular-nums"
                >{{ find(m.id)?.toolIds.length ?? 0 }} of {{ toolsOf(m.id).length }} tools</span
              >
              <ChevronDown
                class="size-4 shrink-0 text-muted transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </AccordionTrigger>
          </AccordionHeader>
        </div>
        <AccordionContent class="border-t border-line bg-side px-4 py-2">
          <label v-for="t in hits(m) ?? toolsOf(m.id)" :key="t.id" class="flex cursor-pointer items-start gap-3 py-2">
            <BaseCheckbox :model-value="has(m.id, t.id)" :label="t.name" @update:model-value="toggle(m.id, t.id)" />
            <span class="min-w-0 flex-1"
              ><code class="break-words">{{ t.name }}</code><StatusTag
                v-if="t.review !== 'reviewed'"
                class="ml-2"
                :state="t.review"
              /><span class="block text-sm text-muted">{{ t.description }}</span></span
            >
          </label>
          <BaseSwitch
            v-if="find(m.id)"
            class="mt-2 border-t border-line py-3"
            label="Include future tools"
            hint="Tools that this MCP adds later are allowed without asking you."
            :model-value="find(m.id)!.includeFutureTools"
            @update:model-value="put(m.id, { includeFutureTools: $event })"
          />
        </AccordionContent>
      </AccordionItem>
    </AccordionRoot>
  </SearchList>
</template>
