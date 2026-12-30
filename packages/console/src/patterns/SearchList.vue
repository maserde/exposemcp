<script setup lang="ts">
import { Search } from '@lucide/vue';

/* Frame for a list of checkboxes that can grow: search on top, the list scrolls. */
defineProps<{ label: string; found: number; total: number; selected: number }>();
const text = defineModel<string>('text', { required: true });
const only = defineModel<boolean>('only', { required: true });
</script>

<template>
  <div class="overflow-hidden rounded-xl border border-line">
    <div class="relative border-b border-line">
      <Search
        class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted"
        aria-hidden="true"
      />
      <!-- Enter must not send the form around this list. -->
      <input
        v-model="text"
        type="search"
        :aria-label="label"
        :placeholder="label"
        autocomplete="off"
        class="h-11 w-full bg-transparent pr-4 pl-11 text-base -outline-offset-2 placeholder:text-muted md:text-[15px]"
        @keydown.enter.prevent
      >
    </div>
    <div
      class="flex min-h-11 items-center justify-between gap-3 border-b border-line bg-side px-4 text-sm text-muted tabular-nums"
    >
      <p role="status">
        {{ selected }} selected<template v-if="text.trim() || only">, showing {{ found }} of {{ total }}</template>
      </p>
      <button v-if="selected || only" type="button" class="link min-h-11 md:min-h-8" @click="only = !only">
        {{ only ? 'Show all' : 'Show selected' }}
      </button>
    </div>
    <div v-if="found" class="max-h-96 divide-y divide-line overflow-y-auto"><slot /></div>
    <div v-else class="px-4 py-6 text-center text-muted">
      <p class="break-words">{{ text.trim() ? `Nothing matches “${text.trim()}”.` : 'Nothing to show.' }}</p>
      <button v-if="text.trim()" type="button" class="link mt-1 min-h-11 md:min-h-8" @click="text = ''">
        Clear search
      </button>
    </div>
  </div>
</template>
