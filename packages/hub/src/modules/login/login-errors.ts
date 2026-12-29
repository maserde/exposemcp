import type { Action } from '@exposemcp/hub/http/actions.ts';
import { httpProblemCodes } from '@exposemcp/hub/http/http-constants.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const loginErrors = {
  /** The login attempt is no longer valid. */
  loginExpired: (): HttpProblem => new HttpProblem(400, 'login_expired', 'This login is no longer valid. Start again.'),
  /** Preserves the public callback failure when the provider cannot exchange the code. */
  exchangeFailed: (): HttpProblem =>
    new HttpProblem(502, httpProblemCodes.loginFailed, 'WorkOS did not accept the login. Start again.'),

  /** A stale store write must never recreate a removed browser session. */
  sessionChanged: (): Error => Object.assign(new Error('The console session changed.'), { code: 'ENOENT' }),
  /** The account cannot be admitted to the Hub. */
  loginNotAllowed: (): HttpProblem =>
    new HttpProblem(403, 'login_not_allowed', 'This account is not on the users list. Ask the Hub owner for access.'),
  /** The session cannot use a route reserved for the owner. */
  ownerRequired: (): HttpProblem => new HttpProblem(403, 'owner_required', 'Only the Hub owner can use this route.'),
  /** The session does not have the management action required by the route. */
  actionRequired: (action: Action): HttpProblem =>
    new HttpProblem(403, 'action_required', `This route requires the ${action} action.`),
  /** The session cannot use a route reserved for listed users. */
  userRequired: (): HttpProblem => new HttpProblem(403, 'user_required', 'Only a listed user can use this route.'),
  /** The login callback has no usable code. */
  loginCancelledOrFailed: (): HttpProblem =>
    new HttpProblem(400, httpProblemCodes.loginFailed, 'The login was cancelled or did not work. Start again.'),
  /** No valid login session was found. */
  loginRequired: (): HttpProblem => new HttpProblem(401, httpProblemCodes.unauthenticated, 'Log in first.'),
  /** The request did not originate at the Hub. */
  wrongOrigin: (): HttpProblem =>
    new HttpProblem(403, 'wrong_origin', 'This request did not come from the pages of the Hub.'),
};
