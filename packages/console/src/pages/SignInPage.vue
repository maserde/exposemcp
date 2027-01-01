<script lang="ts">
export type Role = 'owner' | 'user';
</script>

<script setup lang="ts">
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';

/* Only in the prototype. */
defineProps<{ host: string }>();
const emit = defineEmits<{ enter: [role: Role] }>();
</script>

<template>
  <main class="grid min-h-dvh place-items-center bg-side p-4">
    <div class="card w-full max-w-sm p-7">
      <h1 class="text-2xl font-semibold">Sign in to ExposeMCP</h1>
      <p class="mt-1 text-muted">{{ host }}</p>
      <p class="mt-6 mb-4">The real console sends you to WorkOS here. In this prototype, choose who you are.</p>
      <div class="grid gap-2">
        <BaseButton variant="primary" @click="emit('enter', 'owner')">Continue as the owner</BaseButton
        ><BaseButton @click="emit('enter', 'user')">Continue as Ana, an invited person</BaseButton>
      </div>
    </div>
  </main>
</template>
