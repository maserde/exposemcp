import { type ComputedRef, computed, type Ref, ref, type WritableComputedRef } from 'vue';

export interface Filter<T> {
  text: Ref<string>;
  found: ComputedRef<T[]>;
}

export interface Search<T> extends Filter<T> {
  /** Shows only the selected items. */
  only: WritableComputedRef<boolean>;
}

/** Every word must be somewhere in the text, in any order. */
export function matches(text: string, query: string): boolean {
  const all = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => all.includes(word));
}

/** Search for a list of checkboxes, with a view of only the selected ones. */
export function useSearch<T extends { id: string }>(
  items: Ref<T[]>,
  textOf: (item: T) => string,
  selected: Ref<string[]>,
): Search<T> {
  const text = ref('');
  // A fixed copy: a row that is cleared in this view stays, so a wrong click can be undone.
  const pinned = ref<string[] | null>(null);
  const only = computed({
    get: () => pinned.value !== null,
    set: (on) => (pinned.value = on ? [...selected.value] : null),
  });
  const found = computed(() =>
    items.value.filter((i) => (!pinned.value || pinned.value.includes(i.id)) && matches(textOf(i), text.value.trim())),
  );
  return { text, only, found };
}

/** Search for a plain list or table. */
export function useFilter<T>(items: () => T[], textOf: (item: T) => string): Filter<T> {
  const text = ref('');
  const found = computed(() => items().filter((i) => matches(textOf(i), text.value.trim())));
  return { text, found };
}
