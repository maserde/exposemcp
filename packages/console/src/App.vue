<script setup lang="ts">
import { hubChanges } from '@exposemcp/console/api/changes.ts';
import {
  loadAddresses,
  loadCalls,
  loadConfiguration,
  loadLists,
  loadOwnAccess,
  textOf,
} from '@exposemcp/console/api/load.ts';
import { connectLoginTabs, type TabLogin } from '@exposemcp/console/api/login-tabs.ts';
import { endSession, hubClient, readSession, type Session, type SessionState } from '@exposemcp/console/api/session.ts';
import { setSource } from '@exposemcp/console/data/source.ts';
import { hub } from '@exposemcp/console/data/store.ts';
import type { OwnAccess } from '@exposemcp/console/data/types.ts';
import { changeState, endLoginWait } from '@exposemcp/console/lib/change.ts';
import { route, toast } from '@exposemcp/console/lib/ui.ts';
import MyAccessPage from '@exposemcp/console/pages/MyAccessPage.vue';
import LoginAgain from '@exposemcp/console/patterns/LoginAgain.vue';
import NoteBox from '@exposemcp/console/patterns/NoteBox.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import ConfirmHost from '@exposemcp/console/ui/ConfirmHost.vue';
import ToastHost from '@exposemcp/console/ui/ToastHost.vue';
import { ConfigProvider } from 'reka-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import ConsoleShell from './ConsoleShell.vue';

/* The console of a real Hub. */
const OWN_ACCESS = 'my-access';
/** A page change reads the lists again, but not more often than this. */
const REFRESH_AFTER_MS = 10_000;
const client = hubClient(location.origin);
const state = ref<SessionState>({ status: 'loading' });
const ownAccess = ref<OwnAccess | null>(null);
const problems = ref<string[]>([]);
const isReady = ref(false);
let refreshing: Promise<void> | undefined;
/** Another tab asked for a login, and this tab is where it happened. */
const isLoginTab = ref(false);

const session = computed(() => (state.value.status === 'signed-in' ? state.value.session : null));
const canManage = computed(() => session.value?.role === 'owner' || session.value?.customRole != null);
const showsOwnAccess = computed(
  () => !canManage.value || (session.value?.role === 'user' && route.value === OWN_ACCESS),
);

/** Saves who is signed in, for all pages. */
function useSession({ email, role, customRole, actions }: Session): void {
  Object.assign(hub, {
    address: location.origin,
    email,
    roleName: role === 'owner' ? 'Owner' : (customRole?.name ?? 'User'),
    ownerEmail: role === 'owner' ? email : null,
    actions: role === 'owner' ? null : actions,
  });
}
/** Reads everything that this person may see. Data that is already on the page stays there after an error. */
async function read(): Promise<void> {
  const found: string[] = [];
  let signedOut = false;
  if (canManage.value) {
    const result = await loadLists(client);
    found.push(...result.problems);
    signedOut = result.signedOut;
  }
  if (session.value?.role === 'user') {
    try {
      ownAccess.value = await loadOwnAccess(client);
    } catch (problem) {
      found.push(textOf(problem));
    }
  }
  problems.value = found;
  isReady.value = true;
  if (signedOut) {
    state.value = { status: 'signed-out' };
  }
}
/** Reads the data again. A read that already runs can miss the newest change, so this one starts after it. */
async function refresh(): Promise<void> {
  const before = refreshing;
  const next = (async (): Promise<void> => {
    await before;
    if (session.value) {
      await read();
    }
  })();
  refreshing = next;
  await next;
}
/** Checks the public addresses for the pages that show them. */
function checkAddresses(): void {
  if (canManage.value && ['overview', 'hub-settings'].includes(route.value)) {
    void loadAddresses(client);
  } else if (canManage.value) {
    hub.addressCheck = 'waiting';
  }
}
/** Reads everything again after a problem. */
async function readAgain(): Promise<void> {
  checkAddresses();
  await refresh();
}
/** Reads who is signed in, and then the data. */
async function start(): Promise<void> {
  state.value = { status: 'loading' };
  isReady.value = false;
  state.value = await readSession(client);
  if (session.value) {
    useSession(session.value);
    tabs.announce(session.value);
    await readAgain();
  }
}
/** Signs out of the Hub, then of the login provider. */
async function signOut(): Promise<void> {
  const logoutUrl = await endSession(client);
  if (logoutUrl) {
    location.assign(logoutUrl);
  } else {
    toast('You are still signed in. Try again.', { tone: 'bad' });
  }
}
/** Uses a login of another tab. Returns true when a change here waited for it. */
function useLogin(login: TabLogin): boolean {
  if (!session.value) {
    return false;
  }
  if (login.userId !== session.value.userId) {
    // The cookie now belongs to another person, so nothing on this page is valid.
    endLoginWait(false);
    void start();
    return false;
  }
  const wasWaiting = changeState.loginNeeded;
  if (wasWaiting && login.authenticatedAt !== session.value.authenticatedAt) {
    session.value.authenticatedAt = login.authenticatedAt;
    endLoginWait(true);
    return true;
  }
  return false;
}
const tabs = connectLoginTabs(useLogin, () => {
  isLoginTab.value = true;
  // A browser closes only a tab that a page opened, so the text stays for the other case.
  window.close();
});
onUnmounted(tabs.close);
setSource({
  changes: hubChanges(client),
  calls: (filter, limit, cursor) => loadCalls(client, filter, limit, cursor),
  readConfiguration: (mcp) => loadConfiguration(client, mcp),
  refresh: readAgain,
  signOut,
});
watch(route, () => {
  if (Date.now() - hub.readAt > REFRESH_AFTER_MS) {
    void readAgain();
  } else if (hub.addressCheck === 'waiting') {
    checkAddresses();
  }
});
onMounted(start);
</script>

<template>
  <ConfigProvider>
    <main v-if="isLoginTab" class="grid min-h-dvh place-items-center bg-side p-4">
      <div class="card w-full max-w-sm p-7">
        <h1 class="text-2xl font-semibold">You are logged in again</h1>
        <p role="status" class="mt-1 mb-6 text-muted">
          Your change continues in the other tab. You can close this tab.
        </p>
        <BaseButton class="w-full" @click="isLoginTab = false">Use the console here</BaseButton>
      </div>
    </main>
    <main v-else-if="!session || !isReady" class="grid min-h-dvh place-items-center bg-side p-4">
      <div class="card w-full max-w-sm p-7" :aria-busy="state.status === 'loading'">
        <h1 class="text-2xl font-semibold">ExposeMCP</h1>
        <template v-if="state.status === 'signed-out'">
          <p class="mt-1 mb-6 text-muted">Sign in to manage this Hub or to see your access.</p>
          <BaseButton variant="primary" href="/auth/login" class="w-full">Sign in</BaseButton>
        </template>
        <template v-else-if="state.status === 'failed'">
          <p role="alert" class="mt-1 mb-6 text-bad">{{ state.message }}</p>
          <BaseButton class="w-full" @click="start">Try again</BaseButton>
        </template>
        <p v-else role="status" class="mt-6 text-muted">{{ session ? 'Reading the Hub…' : 'Checking your login…' }}</p>
      </div>
    </main>

    <MyAccessPage
      v-else-if="showsOwnAccess"
      :access="ownAccess"
      :problem="problems[0]"
      @sign-out="signOut"
      @retry="refresh"
    >
      <a v-if="canManage" href="#overview" class="link mt-8 inline-block py-1">Manage this Hub</a>
    </MyAccessPage>

    <ConsoleShell v-else>
      <template #notice>
        <NoteBox v-if="problems.length" tone="bad" class="mb-6" role="alert">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="font-medium">Some data could not be read.</p>
              <p v-for="p in problems" :key="p" class="break-words">{{ p }}</p>
            </div>
            <BaseButton size="sm" @click="readAgain">Try again</BaseButton>
          </div>
        </NoteBox>
      </template>
      <template v-if="session.role === 'user'" #menu
        ><a :href="`#${OWN_ACCESS}`" class="flex h-11 items-center rounded-lg px-3 font-medium hover:bg-hover"
          >My access</a
        ></template
      >
    </ConsoleShell>
    <ConfirmHost />
    <LoginAgain />
    <ToastHost />
  </ConfigProvider>
</template>
