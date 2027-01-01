<script setup lang="ts">
import { Ellipsis } from '@lucide/vue';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
} from 'reka-ui';

export interface MenuItem {
  label: string;
  danger?: boolean;
  run: () => void;
}
defineProps<{ label: string; items: MenuItem[] }>();
</script>

<template>
  <DropdownMenuRoot v-if="items.length">
    <DropdownMenuTrigger
      class="grid size-11 place-items-center rounded-lg hover:bg-hover data-[state=open]:bg-hover md:size-9"
      :aria-label="label"
    >
      <Ellipsis class="size-5" aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent
        align="end"
        :side-offset="4"
        class="anim-pop z-50 min-w-48 rounded-xl border border-line bg-raised p-1 shadow-xl"
      >
        <DropdownMenuItem
          v-for="i in items"
          :key="i.label"
          class="flex min-h-11 items-center rounded-lg px-3 outline-none data-highlighted:bg-hover md:min-h-9"
          :class="i.danger && 'text-bad'"
          @select="i.run()"
          >{{
            i.label
          }}</DropdownMenuItem
        >
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
