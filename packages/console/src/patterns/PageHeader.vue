<script setup lang="ts">
defineProps<{ title: string; text?: string }>();
</script>

<template>
  <header class="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
    <div class="min-w-0">
      <h1 class="text-[28px] leading-tight font-semibold tracking-tight break-words">{{ title }}</h1>
      <p v-if="text" class="mt-1 max-w-[68ch] text-muted">{{ text }}</p>
    </div>
    <div v-if="$slots.default" class="flex flex-wrap gap-2"><slot /></div>
  </header>
</template>
