<script setup lang="ts">
import { Ban, Check, CircleAlert, CircleDashed, Clock, Globe, Lock, WifiOff, X } from '@lucide/vue';
import { computed } from 'vue';

const { state } = defineProps<{ state: keyof typeof map; label?: string }>();
const tones = {
  ok: 'bg-ok-bg text-ok',
  warn: 'bg-warn-bg text-warn',
  bad: 'bg-bad-bg text-bad',
  public: 'bg-public-bg text-public',
  quiet: 'bg-hover text-muted',
};
const map = {
  online: ['ok', Check, 'Online'],
  offline: ['bad', WifiOff, 'Offline'],
  public: ['public', Globe, 'Public'],
  private: ['quiet', Lock, 'Private'],
  uninstalled: ['quiet', CircleDashed, 'Uninstalled'],
  pending: ['warn', Clock, 'Waiting'],
  active: ['ok', Check, 'Active'],
  revoked: ['bad', Ban, 'Blocked'],
  expiring: ['warn', Clock, 'Expires soon'],
  new: ['warn', CircleAlert, 'New'],
  changed: ['warn', CircleAlert, 'Changed'],
  reviewed: ['quiet', Check, 'Reviewed'],
  success: ['ok', Check, 'Success'],
  failed: ['bad', X, 'Failed'],
  denied: ['warn', Ban, 'Denied'],
  cancelled: ['quiet', CircleDashed, 'Cancelled'],
  ok: ['ok', Check, 'OK'],
  missing: ['bad', X, 'Missing'],
  not_created: ['bad', X, 'Not created'],
  conflict: ['bad', X, 'Used by something else'],
  unknown: ['warn', CircleAlert, 'Could not check'],
  external: ['ok', Check, 'Managed by you'],
  not_needed: ['quiet', CircleDashed, 'Not needed'],
  accepted: ['ok', Check, 'Joined'],
  sent: ['quiet', Clock, 'Invited'],
  inviteFailed: ['bad', X, 'Invitation failed'],
} as const;
const item = computed(() => map[state]);
</script>

<template>
  <span
    class="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[13px] font-medium whitespace-nowrap"
    :class="tones[item[0]]"
  >
    <component :is="item[1]" class="size-3.5" aria-hidden="true" />{{ label ?? item[2] }}
  </span>
</template>
