<script setup lang="ts">
import { useSearch } from '@exposemcp/console/lib/use-search.ts';
import BaseCheckbox from '@exposemcp/console/ui/BaseCheckbox.vue';
import { toRef } from 'vue';
import SearchList from './SearchList.vue';

export interface CheckItem {
  id: string;
  label: string;
  hint?: string;
  tag?: string;
}
const props = defineProps<{ items: CheckItem[]; label: string }>();
const ids = defineModel<string[]>({ required: true });
const { text, only, found } = useSearch(toRef(props, 'items'), (i) => `${i.label} ${i.hint ?? ''} ${i.tag ?? ''}`, ids);
/** Chooses one item, or clears it. */
const toggle = (id: string): void => {
  ids.value = ids.value.includes(id) ? ids.value.filter((x) => x !== id) : [...ids.value, id];
};
</script>

<template>
  <SearchList
    v-model:text="text"
    v-model:only="only"
    :label="label"
    :found="found.length"
    :total="items.length"
    :selected="ids.length"
  >
    <label v-for="i in found" :key="i.id" class="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2">
      <BaseCheckbox :model-value="ids.includes(i.id)" :label="i.label" @update:model-value="toggle(i.id)" />
      <span class="min-w-0 flex-1 break-words"
        ><span class="font-medium">{{ i.label }}</span
        ><span v-if="i.hint" class="block text-sm text-muted">{{ i.hint }}</span></span
      >
      <span v-if="i.tag" class="shrink-0 text-sm text-muted">{{ i.tag }}</span>
    </label>
  </SearchList>
</template>
