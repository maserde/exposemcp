<script setup lang="ts">
defineProps<{ title: string; text: string }>();
</script>

<template>
  <div class="px-6 py-12 text-center">
    <p class="text-lg font-semibold">{{ title }}</p>
    <p class="mx-auto mt-1 max-w-[52ch] text-muted">{{ text }}</p>
    <div v-if="$slots.default" class="mt-5 flex justify-center gap-2"><slot /></div>
  </div>
</template>
