<script setup lang="ts">
import { changes } from '@exposemcp/console/data/source.ts';
import type { OwnAccess } from '@exposemcp/console/data/types.ts';
import { change } from '@exposemcp/console/lib/change.ts';
import { ago, confirm } from '@exposemcp/console/lib/ui.ts';
import { useFilter } from '@exposemcp/console/lib/use-search.ts';
import EmptyState from '@exposemcp/console/patterns/EmptyState.vue';
import NoMatch from '@exposemcp/console/patterns/NoMatch.vue';
import PageHeader from '@exposemcp/console/patterns/PageHeader.vue';
import SearchBar from '@exposemcp/console/patterns/SearchBar.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import CopyField from '@exposemcp/console/ui/CopyField.vue';
import StatusTag from '@exposemcp/console/ui/StatusTag.vue';
import { computed } from 'vue';

const { access } = defineProps<{ access: OwnAccess | null; problem?: string }>();
const emit = defineEmits<{ signOut: []; retry: [] }>();
const mcps = computed(() => access?.mcps ?? []);
const apps = computed(() => access?.clients ?? []);
const { text, found } = useFilter(
  () => mcps.value,
  (m) => `${m.name} ${m.tools.map((t) => t.name).join(' ')}`,
);
/** Asks, then ends the login of an own app. */
function disconnect(c: OwnAccess['clients'][number]): void {
  confirm({
    title: `Disconnect ${c.name}?`,
    body: 'It can no longer use your tools. To use it again, sign in from the app.',
    action: 'Disconnect',
    danger: true,
    run: () => change(() => changes().disconnectOwnClient(c.id), `${c.name} is disconnected`),
  });
}
</script>

<template>
  <header class="border-b border-line bg-side">
    <div class="mx-auto flex max-w-4xl items-center justify-between gap-4 px-4 py-3 md:px-8">
      <span class="text-lg font-semibold">ExposeMCP</span>
      <div class="flex min-w-0 items-center gap-3">
        <span class="hidden truncate text-muted sm:block">{{ access?.email }}</span
        ><BaseButton size="sm" @click="emit('signOut')">Sign out</BaseButton>
      </div>
    </div>
  </header>
  <main class="mx-auto max-w-4xl px-4 py-8 md:px-8">
    <EmptyState v-if="problem" class="card" title="Your access could not be read" :text="problem"
      ><BaseButton @click="emit('retry')">Try again</BaseButton></EmptyState
    >
    <EmptyState
      v-else-if="!access"
      class="card"
      title="You no longer have access"
      text="The owner removed you from this Hub. Ask them if this is a mistake."
    />
    <template v-else>
      <PageHeader
        title="My access"
        text="Tools that the owner shares with you. Add an address to your AI app, then sign in with this account."
      />
      <section aria-labelledby="my-mcps" class="mb-10">
        <h2 id="my-mcps" class="mb-3 text-xl font-semibold">What you can use</h2>
        <EmptyState
          v-if="!mcps.length"
          class="card"
          title="Nothing shared yet"
          text="Ask the owner of this Hub to give you access."
        />
        <SearchBar v-model="text" label="Search MCPs and tools" :found="found.length" :total="mcps.length" />
        <NoMatch v-if="mcps.length && !found.length" v-model="text" class="card" />
        <ul class="grid gap-4">
          <li v-for="m in found" :key="m.id" class="card p-5">
            <div class="mb-3 flex items-center justify-between gap-3">
              <h3 class="text-lg font-semibold break-words">{{ m.name }}</h3>
              <StatusTag :state="m.status" />
            </div>
            <CopyField :value="m.url ?? ''" :label="`address of ${m.name}`" />
            <p class="eyebrow mt-4 mb-1">Your tools</p>
            <ul class="flex flex-wrap gap-x-4 gap-y-1">
              <li v-for="t in m.tools" :key="t.id">
                <code>{{ t.name }}</code>
              </li>
            </ul>
          </li>
        </ul>
      </section>
      <section aria-labelledby="my-apps">
        <h2 id="my-apps" class="mb-3 text-xl font-semibold">Your connected apps</h2>
        <p v-if="!apps.length" class="card p-5 text-muted">
          No apps are connected. Add an address above to an AI app to start.
        </p>
        <ul v-else class="card divide-y divide-line">
          <li v-for="c in apps" :key="c.id" class="flex flex-wrap items-center justify-between gap-3 p-5">
            <div>
              <h3 class="font-semibold">{{ c.name }}</h3>
              <p class="text-sm text-muted">Last used {{ ago(c.lastUsedAt) }}</p>
            </div>
            <StatusTag v-if="c.status === 'revoked'" state="revoked" label="Blocked by the owner" /><BaseButton
              v-else
              variant="danger"
              @click="disconnect(c)"
              >Disconnect</BaseButton
            >
          </li>
        </ul>
      </section>
      <slot />
    </template>
  </main>
</template>
