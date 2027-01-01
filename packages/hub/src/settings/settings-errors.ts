import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const addressErrors = {
  /** The Hub, an MCP or a group link already owns this hostname. */
  hostnameTaken: (hostname: string): HttpProblem =>
    new HttpProblem(409, 'hostname_taken', `The hostname "${hostname}" is already in use. Choose another one.`),
};

export const integrationErrors = {
  /** Existing subjects cannot be reused at another provider. */
  providerChangeRequired: (): HttpProblem =>
    new HttpProblem(
      409,
      'login_provider_change_required',
      'Use hub login-provider change to change the login provider or its address.',
    ),

  /** Explains the stricter validation needed for issuer identifiers. */
  invalidProviderAddress:
    'Use an HTTPS address without credentials, query or fragment. HTTP is only allowed on localhost or 127.0.0.1.',

  /** WorkOS rejected the supplied settings. */
  workosRejectedSettings: (error: unknown): HttpProblem =>
    new HttpProblem(
      422,
      httpProblemCodes.integrationTestFailed,
      `WorkOS did not accept these settings: ${error instanceof Error ? error.message : error}`,
    ),
  /** The requested integration is not configured. */
  notConfigured: (name: string): HttpProblem =>
    new HttpProblem(404, 'integration_not_configured', `The integration "${name}" is not set up.`),
  /** Loki rejected the supplied settings. */
  lokiRejectedSettings: (reason: string): HttpProblem =>
    new HttpProblem(422, httpProblemCodes.integrationTestFailed, `Loki did not accept these settings: ${reason}`),
  /** Cloudflare rejected the supplied settings. */
  cloudflareRejectedSettings: (reason: string): HttpProblem =>
    new HttpProblem(422, httpProblemCodes.integrationTestFailed, `Cloudflare did not accept these settings: ${reason}`),
};

export const settingsErrors = {
  /** The required Hub encryption key is missing. */
  missingEncryptionKey: (file: string): Error =>
    new Error(
      `The encryption key of the Hub is missing (${file}). Restore it from a backup. Or run "docker compose run --rm hub hub encryption create", and then set up the Hub again.`,
    ),
};

/** Errors for a step that needs a finished setup. */
export const setupNeededErrors = {
  /** The selected provider no longer has usable settings. */
  providerNotSetUp: (): HttpProblem =>
    new HttpProblem(503, httpProblemCodes.setupNeeded, 'The login provider needs setup. Run hub setup.'),

  /** WorkOS is not configured. */
  workosNotSetUp: (): HttpProblem =>
    new HttpProblem(
      503,
      httpProblemCodes.setupNeeded,
      'WorkOS is not set up yet. Run "hub setup" in the Hub container.',
    ),
  /** The Hub has not been set up. */
  hubNotSetUp: (): HttpProblem =>
    new HttpProblem(
      503,
      httpProblemCodes.setupNeeded,
      'The Hub is not set up yet. Run "hub setup" in the Hub container.',
    ),
  /** The public address is not configured. */
  publicAddressRequired: (): HttpProblem =>
    new HttpProblem(409, httpProblemCodes.setupNeeded, 'The Hub has no public address yet. Run "hub setup" first.'),
  /** Setup or an explicit hostname is required. */
  publicAddressOrHostnameRequired: (): HttpProblem =>
    new HttpProblem(
      409,
      httpProblemCodes.setupNeeded,
      'The Hub has no public address yet. Run "hub setup" first, or give a hostname.',
    ),
};
