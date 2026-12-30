import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const workosErrors = {
  /** WorkOS refused the authorization code. */
  loginRejected: (): HttpProblem =>
    new HttpProblem(502, httpProblemCodes.loginFailed, 'WorkOS did not accept the login. Start again.'),
  /** AuthKit returned a failure status. */
  authKitRejectedRequest: (status: number): Error => new Error(`AuthKit answered with status ${status}`),
  /** AuthKit reported an unexpected issuer. */
  authKitIssuerMismatch: (issuer: unknown): Error => new Error(`AuthKit says that its address is ${issuer}`),
  /** WorkOS refused to send an invitation. */
  invitationRefused: (status: 422 | 502, reason: string = 'WorkOS refused to send the invitation.'): HttpProblem =>
    new HttpProblem(status, 'invitation_refused', reason),
  /** WorkOS is currently unavailable. */
  unavailable: (): HttpProblem =>
    new HttpProblem(503, 'integration_unavailable', 'WorkOS cannot be reached at the moment. Try again later.'),
};
