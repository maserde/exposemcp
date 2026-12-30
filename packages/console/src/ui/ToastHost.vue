<script setup lang="ts">
import { toasts } from '@exposemcp/console/lib/ui.ts';
import { CircleAlert, CircleCheck, X } from '@lucide/vue';
import { ToastAction, ToastClose, ToastProvider, ToastRoot, ToastTitle, ToastViewport } from 'reka-ui';

/** Removes a message after it closes. */
function drop(id: number, open: boolean): void {
  if (!open) {
    toasts.value = toasts.value.filter((t) => t.id !== id);
  }
}
</script>

<template>
  <ToastProvider :duration="6000">
    <ToastRoot
      v-for="t in toasts"
      :key="t.id"
      class="anim-pop flex items-center gap-3 rounded-xl bg-solid py-2 pr-2 pl-4 text-solid-fg shadow-xl"
      @update:open="drop(t.id, $event)"
    >
      <component :is="t.tone === 'ok' ? CircleCheck : CircleAlert" class="size-5 shrink-0" aria-hidden="true" />
      <ToastTitle class="min-w-0 flex-1 py-1.5 break-words">{{ t.title }}</ToastTitle>
      <ToastAction
        v-if="t.undo"
        alt-text="Undo this change"
        class="h-9 rounded-md px-3 font-semibold underline underline-offset-4"
        @click="t.undo()"
        >Undo</ToastAction
      >
      <ToastClose class="grid size-9 shrink-0 place-items-center rounded-md" aria-label="Dismiss"
        ><X class="size-4" aria-hidden="true" /></ToastClose
      >
    </ToastRoot>
    <ToastViewport class="fixed right-0 bottom-0 z-[80] flex w-full max-w-md flex-col gap-2 p-4 outline-none" />
  </ToastProvider>
</template>
