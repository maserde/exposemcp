import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const autoApprovalErrors = {
  /** The owner has not logged in yet. */
  ownerLoginNeeded: (): HttpProblem =>
    new HttpProblem(409, 'owner_login_needed', 'The owner must log in to the Hub once before this.'),
};
