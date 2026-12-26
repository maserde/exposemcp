import { httpProblemCodes } from '../http/http-constants.ts';
import { HttpProblem } from '../http/problem.ts';

export const integrationErrors = {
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
