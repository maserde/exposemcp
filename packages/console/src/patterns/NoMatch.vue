<script setup lang="ts">
import BaseButton from '@exposemcp/console/ui/BaseButton.vue';
import EmptyState from './EmptyState.vue';

const text = defineModel<string>({ required: true });
</script>

<template>
  <EmptyState :title="`Nothing matches “${text.trim()}”`" text="Try another word, or clear the search."
    ><BaseButton @click="text = ''">Clear search</BaseButton></EmptyState
  >
</template>
