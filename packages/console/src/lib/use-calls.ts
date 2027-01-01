import { type CallFilter, source } from '@exposemcp/console/data/source.ts';
import type { Activity } from '@exposemcp/console/data/types.ts';
import { type Ref, ref, watch } from 'vue';

export interface Calls {
  rows: Ref<Activity[]>;
  /** The Hub has more calls than the ones in the list. */
  hasMore: Ref<boolean>;
  loading: Ref<boolean>;
  error: Ref<string>;
  /** Reads the next calls, or the first ones again. */
  read: (next?: boolean) => Promise<void>;
}

/** A list of tool calls that follows its filter. */
export function useCalls(filter: () => CallFilter, limit: number): Calls {
  const rows = ref<Activity[]>([]);
  const cursor = ref<string | null>(null);
  const hasMore = ref(false);
  const loading = ref(false);
  const error = ref('');
  let newest = 0;

  const read = async (next = false): Promise<void> => {
    const mine = ++newest;
    loading.value = true;
    error.value = '';
    try {
      const page = await source().calls(filter(), limit, next ? (cursor.value ?? undefined) : undefined);
      // A slow answer to an old filter must not replace the answer to the new one.
      if (mine === newest) {
        rows.value = next ? [...rows.value, ...page.items] : page.items;
        cursor.value = page.nextCursor;
        hasMore.value = page.nextCursor !== null;
      }
    } catch (problem) {
      if (mine === newest) {
        error.value = problem instanceof Error ? problem.message : String(problem);
      }
    } finally {
      if (mine === newest) {
        loading.value = false;
      }
    }
  };
  watch(filter, () => read(), { immediate: true, deep: true });

  return { rows, hasMore, loading, error, read };
}
