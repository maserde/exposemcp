<script setup lang="ts">
import { changeState } from '@exposemcp/console/lib/change.ts';
import { confirmState } from '@exposemcp/console/lib/ui.ts';
import ChangeStatus from '@exposemcp/console/patterns/ChangeStatus.vue';
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui';
import { watch } from 'vue';

watch(
  () => confirmState.open,
  (now) => {
    changeState.dialogs += now ? 1 : -1;
    changeState.problem = '';
  },
);
/** Runs the change, and closes the question after it was saved. */
async function accept(): Promise<void> {
  const { request } = confirmState;
  const isSaved = await request?.run();
  if (isSaved && confirmState.request === request) {
    confirmState.open = false;
  }
}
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
        <ChangeStatus class="mt-4" />
        <div class="mt-6 flex flex-wrap justify-end gap-2">
          <AlertDialogCancel class="h-11 rounded-lg border border-control/60 px-4 font-medium hover:bg-hover md:h-10"
            >Cancel</AlertDialogCancel
          >
          <button
            type="button"
            class="h-11 rounded-lg px-4 font-medium hover:opacity-85 disabled:opacity-50 md:h-10"
            :disabled="changeState.running"
            :class="confirmState.request?.danger ? 'bg-bad text-bg' : 'bg-solid text-solid-fg'"
            @click="accept"
          >
            {{ confirmState.request?.action }}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
