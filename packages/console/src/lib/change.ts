import { source } from '@exposemcp/console/data/source.ts';
import { reactive } from 'vue';
import { type Toast, toast } from './ui.ts';

/** The code of the Hub for a login that is too old. */
const FRESH_LOGIN_NEEDED = 'fresh_login_needed';
const RELAY_DELAYS_MS = [1500, 5000];

/** The change that runs now, for the dialog that started it. */
export const changeState = reactive({
  running: false,
  /** Why the last change failed. A dialog that is open shows it. */
  problem: '',
  /** A change waits until the person logs in again. */
  loginNeeded: false,
  /** How many dialogs are open. Without one, a problem is a short message. */
  dialogs: 0,
});

interface Waiting {
  retry: () => void;
  cancel: () => void;
}
let waiting: Waiting | undefined;

/** Ends the wait for a new login, and continues the change or leaves it undone. */
export function endLoginWait(isLoggedIn: boolean): void {
  const current = waiting;
  waiting = undefined;
  changeState.loginNeeded = false;
  if (isLoggedIn) {
    current?.retry();
  } else {
    current?.cancel();
  }
}

/** Tells if the Hub wants a new login before this change. */
const needsLogin = (problem: unknown): boolean =>
  problem instanceof Error && 'code' in problem && problem.code === FRESH_LOGIN_NEEDED;

/** Shows why a change failed, where the person looks. */
function report(problem: unknown): void {
  const text = problem instanceof Error ? problem.message : String(problem);
  if (changeState.dialogs) {
    changeState.problem = text;
  } else {
    toast(text, { tone: 'bad' });
  }
}

/** Reads the data again a little later, because a Relay needs some seconds to start an MCP or to connect again. */
export function refreshLater(): void {
  for (const delay of RELAY_DELAYS_MS) {
    setTimeout(() => void source().refresh(), delay);
  }
}

/** Runs one change and reads the data again. Returns false when the change was not saved. */
export async function change(
  run: () => Promise<void>,
  done?: string,
  options: { undo?: Toast['undo'] } = {},
): Promise<boolean> {
  if (changeState.running) {
    return false;
  }
  changeState.running = true;
  changeState.problem = '';
  let failure: unknown;
  let isSaved = false;
  try {
    await run();
    isSaved = true;
  } catch (problem) {
    failure = problem;
  }

  if (needsLogin(failure)) {
    changeState.running = false;
    return new Promise((resolve) => {
      waiting = { retry: (): void => resolve(change(run, done, options)), cancel: (): void => resolve(false) };
      changeState.loginNeeded = true;
    });
  }

  // Also after a failure, because a part of the change can be saved.
  await source().refresh();
  changeState.running = false;
  if (!isSaved) {
    report(failure);
  } else if (done) {
    toast(done, options);
  }

  return isSaved;
}
