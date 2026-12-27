import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { accessErrorMessages } from '@exposemcp/hub/modules/access-grants/access-grants-errors.ts';

export const accessGroupErrors = {
  /** An access group already uses this name. */
  alreadyExists: (name: string | undefined): HttpProblem =>
    new HttpProblem(409, 'access_group_exists', `An access group named "${name}" already exists.`),
  /** No access group has this ID. */
  accessGroupNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'access_group_not_found', accessErrorMessages.accessGroupNotFound(id)),
};
