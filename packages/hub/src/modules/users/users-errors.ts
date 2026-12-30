import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const userErrors = {
  /** Old and new access options cannot be combined. */
  conflictingAccessOptions: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'access', message: 'Use either mcpIds or access, not both.' }]),
  /** The Hub owner cannot be listed as a user. */
  ownerCannotBeListed: (): HttpProblem =>
    httpErrors.invalidFields([
      { field: 'email', message: 'This is the owner. The owner does not need an entry on the users list.' },
    ]),
  /** This email is already on the user list. */
  alreadyExists: (email: string): HttpProblem =>
    new HttpProblem(409, 'user_exists', `"${email}" is already on the list.`),
  /** A linked person can already sign in and needs no invitation. */
  invitationNotNeeded: (): HttpProblem =>
    new HttpProblem(
      409,
      'invitation_not_needed',
      'This user is already linked to a login account and does not need an invitation.',
    ),
  /** No user has this ID. */
  userNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'user_not_found', `There is no user with the ID "${id}".`),
};
