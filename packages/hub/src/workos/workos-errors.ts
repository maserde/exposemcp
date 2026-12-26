import { HttpProblem } from '../http/problem.ts';

export const workosErrors = {
  /** AuthKit returned a failure status. */
  authKitRejectedRequest: (status: number): Error => new Error(`AuthKit answered with status ${status}`),
  /** AuthKit reported an unexpected issuer. */
  authKitIssuerMismatch: (issuer: unknown): Error => new Error(`AuthKit says that its address is ${issuer}`),
  /** WorkOS is currently unavailable. */
  unavailable: (): HttpProblem =>
    new HttpProblem(503, 'integration_unavailable', 'WorkOS cannot be reached at the moment. Try again later.'),
};
