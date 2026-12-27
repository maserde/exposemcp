import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const ownClientErrors = {
  /** The client is not connected or does not belong to the signed-in person. */
  notFound: (): HttpProblem => new HttpProblem(404, 'client_not_found', 'There is no connected client with this ID.'),
  /** A block by the owner must not be replaced by a self-disconnect. */
  blocked: (): HttpProblem => new HttpProblem(409, 'client_blocked', 'The Hub owner blocked this client.'),
};
