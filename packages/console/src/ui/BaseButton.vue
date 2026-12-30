<script setup lang="ts">
const {
  variant = 'secondary',
  size = 'md',
  type = 'button',
} = defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'icon';
  type?: 'button' | 'submit';
  href?: string;
}>();
const variants = {
  primary: 'bg-solid text-solid-fg hover:opacity-85',
  secondary: 'border border-control/60 bg-raised hover:bg-hover',
  ghost: 'hover:bg-hover',
  danger: 'border border-bad text-bad hover:bg-bad-bg',
};
const sizes = { sm: 'h-11 px-3 text-sm md:h-8', md: 'h-11 px-4 md:h-10', icon: 'size-11 md:size-9' };
</script>

<template>
  <component
    :is="href ? 'a' : 'button'"
    :href="href"
    :type="href ? undefined : type"
    class="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap transition-colors disabled:opacity-50"
    :class="[variants[variant], sizes[size]]"
  >
    <slot />
  </component>
</template>
