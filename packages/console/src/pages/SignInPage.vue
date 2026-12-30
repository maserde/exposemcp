<script setup lang="ts">
import { DOMAIN } from '@exposemcp/console/data/store.ts';
import { type Role, role } from '@exposemcp/console/lib/ui.ts';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';

/** Opens the prototype in one of the roles. */
function enter(as: Role): void {
  role.value = as;
  location.hash = 'overview';
}
</script>

<template>
  <main class="grid min-h-dvh place-items-center bg-side p-4">
    <div class="card w-full max-w-sm p-7">
      <h1 class="text-2xl font-semibold">Sign in to ExposeMCP</h1>
      <p class="mt-1 text-muted">hub.{{ DOMAIN }}</p>
      <p class="mt-6 mb-4">The real console sends you to WorkOS here. In this prototype, choose who you are.</p>
      <div class="grid gap-2">
        <BaseButton variant="primary" @click="enter('owner')">Continue as the owner</BaseButton
        ><BaseButton @click="enter('user')">Continue as Ana, an invited person</BaseButton>
      </div>
    </div>
  </main>
</template>
