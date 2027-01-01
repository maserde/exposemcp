import { now } from '@exposemcp/console/data/store.ts';
import { reactive, ref } from 'vue';

/* Views live in the plain hash, for example #mcps or #mcp-grafana. */
const read = (): string => decodeURIComponent(location.hash.slice(1)) || 'overview';
export const route = ref(read());
addEventListener('hashchange', () => {
  route.value = read();
  scrollTo(0, 0);
});

export interface Toast {
  id: number;
  title: string;
  tone: 'ok' | 'bad';
  undo?: () => void;
}
export const toasts = ref<Toast[]>([]);
let toastId = 0;
/** Shows a short message, with an optional undo. */
export function toast(title: string, options: { tone?: Toast['tone']; undo?: () => void } = {}): void {
  // Only the newest: a stack would cover the buttons on a phone.
  toasts.value = [{ id: ++toastId, title, tone: options.tone ?? 'ok', undo: options.undo }];
}

export interface ConfirmRequest {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  /** Returns false when the change was not saved, so the question stays open with the problem. */
  run: () => Promise<boolean>;
}
export const confirmState = reactive<{ open: boolean; request: ConfirmRequest | null }>({ open: false, request: null });
/** Asks the person before a change with consequences. */
export function confirm(request: ConfirmRequest): void {
  confirmState.request = request;
  confirmState.open = true;
}

/** Copies text and reports the result. */
export async function copy(text: string, label = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast('Copying is blocked here. Select the text and copy it.', { tone: 'bad' });
  }
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
/** Writes a time as a distance from now. */
export function ago(time: number | null): string {
  if (time === null) {
    return 'Never';
  }
  const minutes = Math.round((time - now()) / 60_000);
  if (Math.abs(minutes) < 60) {
    return rtf.format(minutes, 'minute');
  }
  if (Math.abs(minutes) < 1440) {
    return rtf.format(Math.round(minutes / 60), 'hour');
  }
  return rtf.format(Math.round(minutes / 1440), 'day');
}
/** Writes a time as a date. */
export const day = (time: number): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(time);
/** Writes a time as a date with seconds. */
export const stamp = (time: number): string =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(time);
/** Writes a number with the matching word. */
export const plural = (n: number, word: string, many = `${word}s`): string => `${n} ${n === 1 ? word : many}`;
