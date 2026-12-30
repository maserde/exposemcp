import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const autoApprovalErrors = {
  /** The switch is gone: clients of the owner always connect without approval (BE-103). */
  autoApprovalAlwaysOn: (): HttpProblem =>
    new HttpProblem(
      409,
      'auto_approval_always_on',
      'Clients of the owner connect without approval, so this cannot be turned off or limited to some MCPs. Limit or block one client instead.',
    ),
};
