import type { LogEvent } from '@exposemcp/shared';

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

export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export const RELAY_CONNECTION_PATH = '/api/v1/relay-connection';

export const fallbackHttpProblems = {
  requestFailedTitle: 'Request failed',
  invalidFieldMessage: 'Not valid.',
  invalidRequestCode: 'invalid_request',
  internalErrorTitle: 'Internal error',
  internalErrorCode: 'internal_error',
  internalErrorDetail: 'Something went wrong. Search the logs for the requestId.',
} as const;
