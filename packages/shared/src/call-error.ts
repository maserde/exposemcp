import type { CallErrorCode } from './protocol.ts';

/** A call that failed on the platform, with a stable code to search for in the logs (BE-34). */
export class CallError extends Error {
  readonly code: CallErrorCode;

  constructor(code: CallErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CallError';
    this.code = code;
  }
}
