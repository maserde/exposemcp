<script setup lang="ts">
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui';

/* Panels go in the default slot as Reka TabsContent. */
defineProps<{ tabs: { value: string; label: string; count?: number }[]; label: string }>();
const model = defineModel<string>();
</script>

<template>
  <TabsRoot v-model="model">
    <TabsList :aria-label="label" class="mb-5 flex gap-1 overflow-x-auto border-b border-line">
      <TabsTrigger
        v-for="t in tabs"
        :key="t.value"
        :value="t.value"
        class="flex h-11 shrink-0 items-center gap-2 border-b-2 border-transparent px-3 font-medium text-muted -outline-offset-2 hover:text-fg data-[state=active]:border-fg data-[state=active]:text-fg"
      >
        {{ t.label
        }}<span v-if="t.count !== undefined" class="rounded-md bg-hover px-1.5 text-[13px] tabular-nums">{{
          t.count
        }}</span>
      </TabsTrigger>
    </TabsList>
    <slot />
  </TabsRoot>
</template>
