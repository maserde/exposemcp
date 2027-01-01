<script setup lang="ts">
import { anasAccess, useSampleData } from '@exposemcp/console/data/sample.ts';
import { db, hub } from '@exposemcp/console/data/store.ts';
import { toast, toasts } from '@exposemcp/console/lib/ui.ts';
import MyAccessPage from '@exposemcp/console/pages/MyAccessPage.vue';
import SignInPage, { type Role } from '@exposemcp/console/pages/SignInPage.vue';
import ConfirmHost from '@exposemcp/console/ui/ConfirmHost.vue';
import ToastHost from '@exposemcp/console/ui/ToastHost.vue';
import { ConfigProvider } from 'reka-ui';
import { ref } from 'vue';
import ConsoleShell from './ConsoleShell.vue';

/* The clickable prototype. */
const role = ref<Role | null>('owner');
useSampleData(() => {
  role.value = null;
  toasts.value = [];
});
/** Opens the prototype in one of the roles. */
function enter(as: Role): void {
  role.value = as;
  toasts.value = [];
  location.hash = 'overview';
}
/** Removes an app of the invited person. */
function disconnect({ id, name }: { id: string; name: string }): void {
  db.clients = db.clients.filter((c) => c.id !== id);
  toast(`${name} is disconnected`);
}
</script>

<template>
  <ConfigProvider>
    <SignInPage v-if="!role" :host="hub.address.replace('https://', '')" @enter="enter" />
    <MyAccessPage v-else-if="role === 'user'" :access="anasAccess" @sign-out="role = null" @disconnect="disconnect">
      <p class="mt-12 text-[13px] text-muted">Prototype with sample data. Reloading the page resets every change.</p>
    </MyAccessPage>
    <ConsoleShell v-else>
      <template #footer
        ><p class="mt-12 text-[13px] text-muted">
          Prototype with sample data. Reloading the page resets every change.
        </p></template
      >
    </ConsoleShell>
    <ConfirmHost />
    <ToastHost />
  </ConfigProvider>
</template>
