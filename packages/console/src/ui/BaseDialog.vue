<script setup lang="ts">
import { X } from '@lucide/vue';
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui';

const { sheet = false, wide = false } = defineProps<{
  title: string;
  description?: string;
  sheet?: boolean;
  wide?: boolean;
}>();
const open = defineModel<boolean>('open', { default: false });
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="anim-fade fixed inset-0 z-40 bg-black/45" />
      <DialogContent
        class="fixed z-50 flex flex-col bg-raised shadow-2xl outline-none"
        :class="
          sheet
            ? 'anim-slide inset-y-0 right-0 w-full max-w-xl border-l border-line'
            : [
                'anim-pop inset-x-3 top-1/2 mx-auto max-h-[calc(100dvh-24px)] -translate-y-1/2 rounded-2xl border border-line md:max-h-[88dvh]',
                wide ? 'max-w-2xl' : 'max-w-lg',
              ]
        "
        v-bind="description ? {} : { 'aria-describedby': undefined }"
      >
        <header class="flex items-start gap-4 px-5 pt-5 pb-4 md:px-6">
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-xl leading-tight font-semibold break-words">{{ title }}</DialogTitle>
            <DialogDescription v-if="description" class="mt-1.5 text-muted">{{ description }}</DialogDescription>
          </div>
          <DialogClose
            class="-mt-1.5 -mr-2 grid size-11 shrink-0 place-items-center rounded-lg hover:bg-hover md:size-9"
            aria-label="Close"
          >
            <X class="size-5" aria-hidden="true" />
          </DialogClose>
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto px-5 pt-1 pb-6 md:px-6"><slot /></div>
        <footer v-if="$slots.footer" class="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5 md:px-6">
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
