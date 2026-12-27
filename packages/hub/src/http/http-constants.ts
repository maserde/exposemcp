import type { LogEvent } from '@exposemcp/shared';
import { MIB_BYTES } from '@exposemcp/shared';

export const httpProblemCodes = {
  setupNeeded: 'setup_needed',
  integrationTestFailed: 'integration_test_failed',
  unauthenticated: 'unauthenticated',
  loginFailed: 'login_failed',
  validationFailed: 'validation_failed',
} as const;

export const validationProblemDetail = 'One or more fields are not valid.';

export const httpLogEvents = {
  httpRequestFailed: { event: 'http_request_failed', message: 'A request failed' },
  relayConnectionFailed: { event: 'relay_connection_failed', message: 'Could not accept a connection' },
} as const satisfies Record<string, LogEvent>;

export const ownerAuditEvents = { ownerChange: 'owner_change' } as const;

export const MAX_BODY_BYTES = 4 * MIB_BYTES;

export const fallbackHttpProblems = {
  requestFailedTitle: 'Request failed',
  invalidFieldMessage: 'Not valid.',
  invalidRequestCode: 'invalid_request',
  internalErrorTitle: 'Internal error',
  internalErrorCode: 'internal_error',
  internalErrorDetail: 'Something went wrong. Search the logs for the requestId.',
} as const;

export const MAX_OWNER_API_PAGE_ROWS = 100;
export const DEFAULT_OWNER_API_PAGE_ROWS = 50;
export const FRESH_LOGIN_MS = 10 * 60_000;
