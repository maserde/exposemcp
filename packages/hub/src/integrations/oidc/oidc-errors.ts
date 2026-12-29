import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { MAX_PROVIDER_CAUSE_DEPTH } from '@exposemcp/hub/integrations/provider-constants.ts';
import { ClientError, ResponseBodyError, WWWAuthenticateChallengeError } from 'openid-client';
import { NETWORK_CODES, SAFE_PROVIDER_CODES } from './oidc-constants.ts';

export const oidcErrors = {
  /** Reports all unsupported capabilities without echoing metadata. */
  settingsIncomplete: (items: string[]): HttpProblem =>
    new HttpProblem(
      422,
      httpProblemCodes.integrationTestFailed,
      `The login provider is missing or rejected: ${items.join(', ')}.`,
    ),

  /** Preserves the discovery failure for internal diagnostics only. */
  discoveryFailed: (cause: unknown): HttpProblem => {
    const problem = oidcErrors.settingsIncomplete(['discovery']);
    Object.defineProperty(problem, 'cause', { value: cause });

    return problem;
  },

  /** Keeps transport details for logging without returning the authorization URL. */
  authorizationProbeFailed: (cause: unknown): HttpProblem => {
    const problem = oidcErrors.settingsIncomplete(['authorization endpoint connectivity']);
    Object.defineProperty(problem, 'cause', { value: cause });

    return problem;
  },

  /** Distinguishes a failed endpoint probe from a credential rejection. */
  unexpectedTokenResponse: (code: string): HttpProblem =>
    new HttpProblem(
      422,
      httpProblemCodes.integrationTestFailed,
      `The token endpoint did not answer as expected (${code}).`,
    ),

  /** Rejects a login without the required evidence. */
  loginIncomplete: (item: string): HttpProblem =>
    new HttpProblem(502, httpProblemCodes.loginFailed, `Login requires a valid ${item}.`),

  /** Keeps transient failures retryable. */
  unavailable: (): HttpProblem =>
    new HttpProblem(503, 'integration_unavailable', 'The login provider is unavailable. Try again later.'),

  /** Refuses delivery without exposing the invitation response body. */
  invitationRefused: (): HttpProblem =>
    new HttpProblem(422, 'invitation_refused', 'The login provider refused the invitation.'),
};

interface OidcErrorDetails {
  name: string;
  code?: string;
  status?: number;
  causeCode?: string;
  message?: string;
}

/** Returns only trusted SDK fields because provider descriptions and bodies can echo codes, tokens or emails. */
export function safeOidcError(error: unknown): OidcErrorDetails {
  const failure = error instanceof HttpProblem && error.cause !== undefined ? error.cause : error;
  const details: OidcErrorDetails = { name: failure instanceof Error ? failure.constructor.name : typeof failure };
  if (failure instanceof HttpProblem) {
    return { ...details, status: failure.status, code: failure.code, message: failure.message };
  }

  if (failure instanceof ResponseBodyError || failure instanceof WWWAuthenticateChallengeError) {
    details.status = failure.status;
    details.code = failure.code;
    if (failure instanceof ResponseBodyError && SAFE_PROVIDER_CODES.has(failure.error)) {
      details.code = failure.error;
    }
  } else if (failure instanceof ClientError) {
    details.code = failure.code;
  } else if (failure instanceof DOMException) {
    details.name = failure.name;
  }

  let cause: unknown = failure;
  for (let depth = 0; depth < MAX_PROVIDER_CAUSE_DEPTH; depth++) {
    if (cause instanceof Response) {
      details.status = cause.status;
      break;
    }

    if (!cause || typeof cause !== 'object') {
      break;
    }

    if ('code' in cause && typeof cause.code === 'string' && NETWORK_CODES.has(cause.code)) {
      details.causeCode = cause.code;
      break;
    }

    cause = cause instanceof Error ? cause.cause : undefined;
  }

  return details;
}

/** Separates a transport outage from a response that failed protocol validation. */
export function isProviderOutage(error: unknown): boolean {
  const { code, status, causeCode, name } = safeOidcError(error);
  if (status !== undefined) {
    return status >= 500 || status === 408;
  }

  const timedOut =
    code === 'OAUTH_TIMEOUT' || code === 'OAUTH_ABORT' || name === 'TimeoutError' || name === 'AbortError';
  const fetchFailed = error instanceof TypeError && error.message === 'fetch failed';

  return timedOut || fetchFailed || causeCode !== undefined;
}
