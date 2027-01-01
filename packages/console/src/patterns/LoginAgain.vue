<script setup lang="ts">
import { hub } from '@exposemcp/console/data/store.ts';
import { changeState, endLoginWait } from '@exposemcp/console/lib/change.ts';
import {
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui';

/* The login opens in a new tab, so a form on this page keeps what was typed. */
</script>

<template>
  <AlertDialogRoot :open="changeState.loginNeeded" @update:open="$event || endLoginWait(false)">
    <AlertDialogPortal>
      <AlertDialogOverlay class="anim-fade fixed inset-0 z-[75] bg-black/45" />
      <AlertDialogContent
        class="anim-pop fixed inset-x-3 top-1/2 z-[76] mx-auto max-w-md -translate-y-1/2 rounded-2xl border border-line bg-raised p-6 shadow-2xl"
      >
        <AlertDialogTitle class="text-xl leading-tight font-semibold">Log in again to save this</AlertDialogTitle>
        <AlertDialogDescription class="mt-2 text-muted"
          >This change needs a login from the last 10 minutes. The login opens in a new tab. Use
          <strong class="break-all">{{ hub.email }}</strong>. This page then saves the change.</AlertDialogDescription
        >
        <div class="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            class="h-11 rounded-lg border border-control/60 px-4 font-medium hover:bg-hover md:h-10"
            @click="endLoginWait(false)"
          >
            Cancel
          </button>
          <a
            href="/auth/login"
            target="_blank"
            rel="noopener"
            class="inline-flex h-11 items-center rounded-lg bg-solid px-4 font-medium text-solid-fg hover:opacity-85 md:h-10"
            >Log in</a
          >
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
