<script setup lang="ts">
import { confirmState } from '@exposemcp/console/lib/ui.ts';
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui';
</script>

<template>
  <AlertDialogRoot v-model:open="confirmState.open">
    <AlertDialogPortal>
      <AlertDialogOverlay class="anim-fade fixed inset-0 z-[60] bg-black/45" />
      <AlertDialogContent
        class="anim-pop fixed inset-x-3 top-1/2 z-[70] mx-auto max-w-md -translate-y-1/2 rounded-2xl border border-line bg-raised p-6 shadow-2xl"
      >
        <AlertDialogTitle class="text-xl leading-tight font-semibold break-words">{{
          confirmState.request?.title
        }}</AlertDialogTitle>
        <AlertDialogDescription class="mt-2 text-muted">{{ confirmState.request?.body }}</AlertDialogDescription>
        <div class="mt-6 flex flex-wrap justify-end gap-2">
          <AlertDialogCancel class="h-11 rounded-lg border border-control/60 px-4 font-medium hover:bg-hover md:h-10"
            >Cancel</AlertDialogCancel
          >
          <AlertDialogAction
            class="h-11 rounded-lg px-4 font-medium hover:opacity-85 md:h-10"
            :class="confirmState.request?.danger ? 'bg-bad text-bg' : 'bg-solid text-solid-fg'"
            @click="confirmState.request?.run()"
            >{{
              confirmState.request?.action
            }}</AlertDialogAction
          >
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
