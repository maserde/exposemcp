import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const externalResourceErrors = {
  /** The saved changes did not all reach the public addresses. */
  publicAddressIncomplete: (steps: string): HttpProblem =>
    new HttpProblem(
      502,
      'public_address_incomplete',
      `The change is saved, but not every public address is ready. ${steps}. Fix the cause, and then run "hub addresses repair".`,
    ),
  /** The Cloudflare token lacks a permission. */
  tokenPermissionRequired: (permission: string, cause: unknown): Error =>
    new Error(`The API token needs the permission "${permission}".`, { cause }),
  /** The Cloudflare token cannot see the zone. */
  zoneNotVisible: (hostname: string): Error =>
    new Error(
      `The API token cannot see the domain of ${hostname}. It needs the permission "Zone, Zone, Read" for this domain.`,
    ),
};
