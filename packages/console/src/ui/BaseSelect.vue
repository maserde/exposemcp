<script setup lang="ts">
import { Check, ChevronDown } from '@lucide/vue';
import {
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from 'reka-ui';

export interface Option {
  value: string;
  label: string;
  hint?: string;
  disabled?: boolean;
}
defineProps<{ options: Option[]; id?: string; label?: string; placeholder?: string }>();
const model = defineModel<string>();
</script>

<template>
  <SelectRoot v-model="model">
    <SelectTrigger
      :id="id"
      :aria-label="label"
      class="field flex items-center justify-between gap-2 text-left hover:bg-hover"
    >
      <span class="truncate"><SelectValue :placeholder="placeholder ?? 'Choose'" /></span>
      <SelectIcon><ChevronDown class="size-4 text-muted" aria-hidden="true" /></SelectIcon>
    </SelectTrigger>
    <SelectPortal>
      <SelectContent
        position="popper"
        :side-offset="6"
        class="anim-pop z-[60] max-h-[var(--reka-select-content-available-height)] w-max max-w-[min(26rem,calc(100vw-24px))] min-w-[var(--reka-select-trigger-width)] rounded-xl border border-line bg-raised p-1 shadow-xl"
      >
        <SelectViewport>
          <SelectItem
            v-for="o in options"
            :key="o.value"
            :value="o.value"
            :disabled="o.disabled"
            class="flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 outline-none data-disabled:cursor-not-allowed data-disabled:text-muted data-highlighted:bg-hover md:min-h-9"
          >
            <span class="min-w-0 flex-1">
              <SelectItemText>{{ o.label }}</SelectItemText>
              <span v-if="o.hint" class="block text-[13px] text-muted">{{ o.hint }}</span>
            </span>
            <SelectItemIndicator><Check class="size-4" aria-hidden="true" /></SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
