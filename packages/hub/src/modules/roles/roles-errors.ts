import type { Action } from '@exposemcp/hub/http/actions.ts';
import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const reservedRoleNameMessage = 'Owner and user are reserved role names.';

export const roleErrors = {
  /** No role has this ID. */
  notFound: (id: string): HttpProblem => new HttpProblem(404, 'role_not_found', `No role has ID ${id}.`),
  /** The assignment body refers to a role that does not exist. */
  unknownAssignmentRole: (id: string): HttpProblem =>
    httpErrors.invalidFields([{ field: 'roleId', message: `No role has ID ${id}.` }]),
  /** The role name is already taken. */
  alreadyExists: (name: string): HttpProblem =>
    new HttpProblem(409, 'role_exists', `A role named "${name}" already exists.`),
  /** The role cannot be removed while it has assignments. */
  inUse: (count: number): HttpProblem =>
    new HttpProblem(409, 'role_in_use', `This role is assigned to ${count} ${count === 1 ? 'person' : 'people'}.`),
  /** The supplied snapshot no longer matches the role. */
  resourceChanged: (): HttpProblem =>
    new HttpProblem(409, 'resource_changed', 'The role actions changed. Read the role and try again.'),
  /** The caller cannot give or change actions they do not hold. */
  actionNotHeld: (actions: readonly Action[]): HttpProblem =>
    new HttpProblem(403, 'action_not_held', `You do not hold these actions: ${actions.join(', ')}.`),
  /** The caller cannot change their own role or assignment. */
  ownRoleChange: (): HttpProblem => new HttpProblem(403, 'own_role_change', 'You cannot change your own role.'),
};
