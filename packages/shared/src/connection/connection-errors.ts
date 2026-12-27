import { CallError } from '@exposemcp/shared/call-error.ts';
import { callErrorCodes, MAX_MESSAGE_BYTES } from './connection-constants.ts';

export const connectionErrors = {
  /** The serialized message exceeds the byte limit. */
  messageTooLarge: (bytes: number): CallError =>
    new CallError(callErrorCodes.messageTooLarge, `The message has ${bytes} bytes. The limit is ${MAX_MESSAGE_BYTES}.`),
  /** The expected message did not arrive in time. */
  messageTimedOut: (timeoutMs: number): Error => new Error(`No message within ${timeoutMs} ms`),
  /** The received message could not be parsed. */
  invalidMessage: (cause: unknown): Error => new Error('Received a message that is not valid', { cause }),
  /** The connection closed before the expected message. */
  closedBeforeMessage: (code: number, reason: string): Error =>
    new Error(`The connection closed with code ${code} ${reason}`.trim()),
};
