<script setup lang="ts">
import { endSession, hubClient, readSession, type SessionState } from '@exposemcp/console/api/session.ts';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import { computed, onMounted, ref } from 'vue';

const client = hubClient(location.origin);
const state = ref<SessionState>({ status: 'loading' });
const signOutFailed = ref(false);
const signingOut = ref(false);
const roleName = computed(() => {
  if (state.value.status !== 'signed-in') {
    return '';
  }
  const { role, customRole } = state.value.session;
  return role === 'owner' ? 'Owner' : (customRole?.name ?? 'User');
});

/** Reads the session again, also after an error. */
async function load(): Promise<void> {
  state.value = { status: 'loading' };
  state.value = await readSession(client);
}

/** Signs out of the Hub, then of the login provider. */
async function signOut(): Promise<void> {
  signingOut.value = true;
  const logoutUrl = await endSession(client);
  signingOut.value = false;
  signOutFailed.value = !logoutUrl;
  if (logoutUrl) {
    location.assign(logoutUrl);
  }
}
onMounted(load);
</script>

<template>
  <main class="grid min-h-dvh place-items-center bg-side p-4">
    <div class="card w-full max-w-sm p-7" :aria-busy="state.status === 'loading'">
      <h1 class="text-2xl font-semibold">ExposeMCP</h1>

      <p v-if="state.status === 'loading'" role="status" class="mt-6 text-muted">Checking your login…</p>

      <template v-else-if="state.status === 'signed-out'">
        <p class="mt-1 mb-6 text-muted">Sign in to manage this Hub or to see your access.</p>
        <BaseButton variant="primary" href="/auth/login" class="w-full">Sign in</BaseButton>
      </template>

      <template v-else-if="state.status === 'failed'">
        <p role="alert" class="mt-1 mb-6 text-bad">{{ state.message }}</p>
        <BaseButton class="w-full" @click="load">Try again</BaseButton>
      </template>

      <template v-else>
        <dl class="mt-6 grid gap-4">
          <div>
            <dt class="text-muted">Signed in as</dt>
            <dd class="font-medium break-all">{{ state.session.email }}</dd>
          </div>
          <div>
            <dt class="text-muted">Role</dt>
            <dd class="font-medium">{{ roleName }}</dd>
          </div>
        </dl>
        <p class="mt-6 mb-6 text-muted">The pages to manage this Hub are not available yet.</p>
        <p v-if="signOutFailed" role="alert" class="mb-4 text-bad">You are still signed in. Try again.</p>
        <BaseButton class="w-full" :disabled="signingOut" @click="signOut">Sign out</BaseButton>
      </template>
    </div>
  </main>
</template>
