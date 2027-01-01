<script setup lang="ts">
import { changeState } from '@exposemcp/console/lib/change.ts';
import NoteBox from './NoteBox.vue';
</script>

<template>
  <NoteBox v-if="changeState.problem" tone="bad" role="alert"
    ><p class="break-words">{{ changeState.problem }}</p></NoteBox
  >
  <p v-else-if="changeState.running" role="status" class="text-muted">Saving…</p>
</template>
