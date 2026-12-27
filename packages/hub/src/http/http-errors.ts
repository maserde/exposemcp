import { httpProblemCodes, validationProblemDetail } from './http-constants.ts';
import { type FieldError, HttpProblem } from './problem.ts';

export const httpErrors = {
  /** The requested address does not exist. */
  addressNotFound: (): HttpProblem => new HttpProblem(404, 'not_found', 'This address does not exist.'),
  /** Request field validation failed. */
  invalidFields: (errors: FieldError[]): HttpProblem =>
    new HttpProblem(422, httpProblemCodes.validationFailed, validationProblemDetail, { errors }),
  /** A secret change needs a recent login. */
  freshLoginRequired: (): HttpProblem =>
    new HttpProblem(403, 'fresh_login_needed', 'Log in again before you change a secret.'),
};
