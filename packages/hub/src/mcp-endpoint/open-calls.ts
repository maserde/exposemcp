export interface OpenCallKey {
  credentialId: string;
  mcp: string;
  sessionId: string;
  callId: string | number;
}

/**
 * Finds a running call when an older client cancels it with a separate request (BE-41).
 * The credential is part of the key, so a client can never cancel the call of another one.
 */
export class OpenCalls {
  private readonly calls = new Map<string, AbortController>();

  /** Returns a signal for the call, and a function to remove the call when it ends. */
  add(key: OpenCallKey): { signal: AbortSignal; remove: () => void } {
    const text = toText(key);
    const controller = new AbortController();
    this.calls.set(text, controller);
    return {
      signal: controller.signal,
      remove: () => {
        if (this.calls.get(text) === controller) {
          this.calls.delete(text);
        }
      },
    };
  }

  cancel(key: OpenCallKey): void {
    this.calls.get(toText(key))?.abort();
  }
}

function toText({ credentialId, mcp, sessionId, callId }: OpenCallKey): string {
  return JSON.stringify([credentialId, mcp, sessionId, callId]);
}
