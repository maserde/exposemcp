<script setup lang="ts">
import { DOMAIN, mcpOf, OWNER, pendingClients, unreviewedTools } from '@exposemcp/console/data/store.ts';
import { role, route, toasts } from '@exposemcp/console/lib/ui.ts';
import ActivityPage from '@exposemcp/console/pages/ActivityPage.vue';
import ApiKeysPage from '@exposemcp/console/pages/ApiKeysPage.vue';
import AppsPage from '@exposemcp/console/pages/AppsPage.vue';
import GroupsPage from '@exposemcp/console/pages/GroupsPage.vue';
import HubSettingsPage from '@exposemcp/console/pages/HubSettingsPage.vue';
import McpDetailPage from '@exposemcp/console/pages/McpDetailPage.vue';
import McpsPage from '@exposemcp/console/pages/McpsPage.vue';
import MyAccessPage from '@exposemcp/console/pages/MyAccessPage.vue';
import OverviewPage from '@exposemcp/console/pages/OverviewPage.vue';
import PeoplePage from '@exposemcp/console/pages/PeoplePage.vue';
import RelaysPage from '@exposemcp/console/pages/RelaysPage.vue';
import SignInPage from '@exposemcp/console/pages/SignInPage.vue';
import CommandPalette from '@exposemcp/console/patterns/CommandPalette.vue';
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import ConfirmHost from '@exposemcp/console/ui/ConfirmHost.vue';
import ToastHost from '@exposemcp/console/ui/ToastHost.vue';
import {
  Activity,
  AppWindow,
  Boxes,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  ServerCog,
  Settings,
  UserRound,
  UsersRound,
} from '@lucide/vue';
import { ConfigProvider, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';

const nav = [
  { group: null, items: [{ to: 'overview', label: 'Overview', icon: LayoutDashboard }] },
  {
    group: 'Servers',
    items: [
      { to: 'mcps', label: 'MCPs', icon: Boxes },
      { to: 'relays', label: 'Relays', icon: ServerCog },
    ],
  },
  {
    group: 'Access',
    items: [
      { to: 'apps', label: 'Apps', icon: AppWindow },
      { to: 'people', label: 'People', icon: UserRound },
      { to: 'groups', label: 'MCP tool groups', icon: UsersRound },
      { to: 'api-keys', label: 'API keys', icon: KeyRound },
    ],
  },
  {
    group: 'Hub',
    items: [
      { to: 'activity', label: 'Activity', icon: Activity },
      { to: 'hub-settings', label: 'Settings', icon: Settings },
    ],
  },
];
const pages: Record<string, unknown> = {
  overview: OverviewPage,
  mcps: McpsPage,
  relays: RelaysPage,
  apps: AppsPage,
  people: PeoplePage,
  groups: GroupsPage,
  'api-keys': ApiKeysPage,
  activity: ActivityPage,
  'hub-settings': HubSettingsPage,
};
const detail = computed(() => (route.value.startsWith('mcp-') ? mcpOf(`mcp_${route.value.slice(4)}`) : undefined));
const page = computed(() => pages[route.value] ?? (route.value.startsWith('mcp-') ? McpsPage : OverviewPage));
/** Tells if the navigation item belongs to the open page. */
const isCurrent = (to: string): boolean =>
  route.value === to ||
  (to === 'mcps' && route.value.startsWith('mcp-')) ||
  (to === 'overview' && !detail.value && !pages[route.value] && !route.value.startsWith('mcp-'));
/** Counts what waits for the owner on a page. */
const badge = (to: string): number =>
  to === 'apps' ? pendingClients.value.length : to === 'mcps' ? unreviewedTools.value.length : 0;
/** Explains the number of a badge to screen readers. */
const badgeText = (to: string): string => (to === 'apps' ? 'waiting for approval' : 'tools to review');

const menuOpen = ref(false);
const searchOpen = ref(false);
watch(route, () => (menuOpen.value = false));
watch(role, () => {
  menuOpen.value = false;
  toasts.value = [];
});
/** Opens the search with Command+K or Ctrl+K. */
const onKey = (e: KeyboardEvent): void => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && role.value === 'owner') {
    e.preventDefault();
    searchOpen.value = true;
  }
};
onMounted(() => addEventListener('keydown', onKey));
onUnmounted(() => removeEventListener('keydown', onKey));
</script>

<template>
  <ConfigProvider>
    <SignInPage v-if="role === 'signed-out'" />
    <MyAccessPage v-else-if="role === 'user'" />
    <div v-else class="lg:grid lg:grid-cols-[248px_minmax(0,1fr)]">
      <a
        href="#main-content"
        class="sr-only z-50 rounded-lg bg-solid px-4 py-3 text-solid-fg focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        @click.prevent="($refs.main as HTMLElement).focus()"
        >Skip to content</a
      >

      <header class="sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-line bg-side px-2 lg:hidden">
        <BaseButton variant="ghost" size="icon" aria-label="Open menu" @click="menuOpen = true"
          ><Menu class="size-5" aria-hidden="true" /></BaseButton
        >
        <span class="flex-1 font-semibold">ExposeMCP</span>
        <BaseButton variant="ghost" size="icon" aria-label="Search" @click="searchOpen = true"
          ><Search class="size-5" aria-hidden="true" /></BaseButton
        >
      </header>

      <DialogRoot v-model:open="menuOpen">
        <DialogPortal>
          <DialogOverlay class="anim-fade fixed inset-0 z-40 bg-black/45 lg:hidden" />
          <DialogContent
            class="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col overflow-y-auto border-r border-line bg-side p-3 outline-none lg:hidden"
            :aria-describedby="undefined"
          >
            <DialogTitle class="px-3 pt-2 pb-4 text-lg font-semibold">ExposeMCP</DialogTitle>
            <nav aria-label="Main">
              <div v-for="g in nav" :key="g.group ?? 'top'" class="mb-4">
                <p v-if="g.group" class="eyebrow px-3 pb-1">{{ g.group }}</p>
                <a
                  v-for="i in g.items"
                  :key="i.to"
                  :href="`#${i.to}`"
                  :aria-current="isCurrent(i.to) ? 'page' : undefined"
                  class="flex h-11 items-center gap-3 rounded-lg px-3 font-medium hover:bg-hover aria-[current=page]:bg-solid aria-[current=page]:text-solid-fg"
                  @click="menuOpen = false"
                >
                  <component :is="i.icon" class="size-[18px]" aria-hidden="true" /><span class="flex-1">{{
                    i.label
                  }}</span>
                  <span v-if="badge(i.to)" class="rounded-md bg-warn-bg px-1.5 text-[13px] text-warn tabular-nums"
                    >{{ badge(i.to) }}<span class="sr-only"> {{ badgeText(i.to) }}</span></span
                  >
                </a>
              </div>
            </nav>
            <button
              type="button"
              class="mt-auto flex h-11 items-center gap-3 rounded-lg px-3 font-medium hover:bg-hover"
              @click="role = 'signed-out'"
            >
              <LogOut class="size-[18px]" aria-hidden="true" />Sign out
            </button>
          </DialogContent>
        </DialogPortal>
      </DialogRoot>

      <aside class="sticky top-0 hidden h-dvh flex-col overflow-y-auto border-r border-line bg-side p-3 lg:flex">
        <a href="#overview" class="rounded-lg px-3 pt-2 pb-3">
          <span class="block text-lg leading-tight font-semibold">ExposeMCP</span>
          <span class="block text-[13px] text-muted">hub.{{ DOMAIN }}</span>
        </a>
        <button
          type="button"
          class="mb-5 flex h-10 items-center gap-2 rounded-lg border border-control/60 bg-raised px-3 text-muted hover:text-fg"
          @click="searchOpen = true"
        >
          <Search class="size-4" aria-hidden="true" /><span class="flex-1 text-left">Search</span
          ><kbd class="font-sans text-[13px]">⌘K</kbd>
        </button>
        <nav aria-label="Main">
          <div v-for="g in nav" :key="g.group ?? 'top'" class="mb-4">
            <p v-if="g.group" class="eyebrow px-3 pb-1">{{ g.group }}</p>
            <a
              v-for="i in g.items"
              :key="i.to"
              :href="`#${i.to}`"
              :aria-current="isCurrent(i.to) ? 'page' : undefined"
              class="mb-0.5 flex h-9 items-center gap-3 rounded-lg px-3 font-medium hover:bg-hover aria-[current=page]:bg-solid aria-[current=page]:text-solid-fg"
            >
              <component :is="i.icon" class="size-[18px]" aria-hidden="true" /><span class="flex-1">{{ i.label }}</span>
              <span v-if="badge(i.to)" class="rounded-md bg-warn-bg px-1.5 text-[13px] text-warn tabular-nums"
                >{{ badge(i.to) }}<span class="sr-only"> {{ badgeText(i.to) }}</span></span
              >
            </a>
          </div>
        </nav>
        <div class="mt-auto flex items-center gap-2 border-t border-line pt-3 pl-3">
          <div class="min-w-0 flex-1">
            <p class="font-medium">Owner</p>
            <p class="truncate text-[13px] text-muted">{{ OWNER }}</p>
          </div>
          <BaseButton variant="ghost" size="icon" aria-label="Sign out" @click="role = 'signed-out'"
            ><LogOut class="size-[18px]" aria-hidden="true" /></BaseButton
          >
        </div>
      </aside>

      <main ref="main" tabindex="-1" class="min-w-0 px-4 py-6 outline-none md:px-8 md:py-8">
        <div class="mx-auto max-w-6xl">
          <McpDetailPage v-if="detail" :key="detail.id" :mcp="detail" />
          <component :is="page" v-else :key="route" />
          <p class="mt-12 text-[13px] text-muted">
            Prototype with sample data. Reloading the page resets every change.
          </p>
        </div>
      </main>
      <CommandPalette v-model:open="searchOpen" />
    </div>
    <ConfirmHost />
    <ToastHost />
  </ConfigProvider>
</template>
