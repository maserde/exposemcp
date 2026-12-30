<script setup lang="ts">
import { matches } from '@exposemcp/console/lib/use-search.ts';
import { Check, ChevronDown, Search } from '@lucide/vue';
import {
  ListboxContent,
  ListboxFilter,
  ListboxItem,
  ListboxRoot,
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
} from 'reka-ui';
import { computed, nextTick, ref, watch } from 'vue';
import type { Option } from './BaseSelect.vue';

/* BaseSelect for lists that can grow. Short fixed lists stay in BaseSelect. */
const props = defineProps<{ options: Option[]; label: string; searchLabel: string; id?: string }>();
const model = defineModel<string>({ required: true });
const open = ref(false);
const text = ref('');
watch(open, () => (text.value = ''));
const current = computed(() => props.options.find((o) => o.value === model.value));
const found = computed(() => props.options.filter((o) => matches(`${o.label} ${o.hint ?? ''}`, text.value.trim())));
/** Sets the value and closes the list. */
function pick(value: string): void {
  model.value = value;
  open.value = false;
}
/* Fast typing can press Enter before the first result is highlighted. */
async function openFirst(e: KeyboardEvent): Promise<void> {
  if ((e.currentTarget as HTMLElement).getAttribute('aria-activedescendant')) {
    return;
  }
  await nextTick();
  const first = found.value.find((o) => !o.disabled);
  if (open.value && text.value.trim() && first) {
    pick(first.value);
  }
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger
      :id="id"
      :aria-label="`${label}: ${current?.label ?? 'Choose'}`"
      class="field flex items-center justify-between gap-2 text-left hover:bg-hover"
    >
      <span class="truncate">{{ current?.label ?? 'Choose' }}</span><ChevronDown
        class="size-4 shrink-0 text-muted"
        aria-hidden="true"
      />
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        align="start"
        :side-offset="6"
        :collision-padding="12"
        :aria-label="label"
        class="anim-pop z-[60] w-max max-w-[min(26rem,calc(100vw-24px))] min-w-[max(16rem,var(--reka-popover-trigger-width))] overflow-hidden rounded-xl border border-line bg-raised shadow-xl outline-none"
      >
        <ListboxRoot :model-value="model">
          <div class="flex items-center gap-2 border-b border-line px-4">
            <Search class="size-4 shrink-0 text-muted" aria-hidden="true" />
            <ListboxFilter
              v-model="text"
              auto-focus
              :aria-label="searchLabel"
              :placeholder="searchLabel"
              class="h-11 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted md:text-[15px]"
              @keydown.enter="openFirst"
            />
          </div>
          <ListboxContent class="max-h-72 overflow-y-auto p-1" :aria-label="label">
            <ListboxItem
              v-for="o in found"
              :key="o.value"
              :value="o.value"
              :disabled="o.disabled"
              class="flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 outline-none data-disabled:cursor-not-allowed data-disabled:text-muted data-highlighted:bg-hover md:min-h-9"
              @select.prevent="pick(o.value)"
            >
              <span class="min-w-0 flex-1 break-words"
                >{{ o.label }}<span v-if="o.hint" class="block text-[13px] text-muted">{{ o.hint }}</span></span
              >
              <Check v-if="o.value === model" class="size-4 shrink-0" aria-hidden="true" />
            </ListboxItem>
          </ListboxContent>
          <p v-if="!found.length" role="status" class="px-4 pt-2 pb-4 break-words text-muted">
            Nothing matches “{{ text.trim() }}”.
          </p>
        </ListboxRoot>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
