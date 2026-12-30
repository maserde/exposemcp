import type { LogEvent } from '@exposemcp/shared';

export const autoApprovalAuditEvents = { clientAdmitted: 'client_admitted' } as const;

export const autoApprovalLogEvents = {
  clientRecognized: { event: 'client_recognized', message: 'A known client app registered again' },
  emptyGroup: { event: 'client_not_admitted', message: 'The MCP tool group has no saved tools' },
  clientNotAdmitted: {
    event: 'client_not_admitted',
    message: 'The MCP has no known tools yet',
  },
  clientAdmitted: {
    event: autoApprovalAuditEvents.clientAdmitted,
    message: 'A client app was admitted',
  },
} as const satisfies Record<string, LogEvent>;

export const MAX_AUTO_APPROVAL_MCPS = 100;
export const AUTO_APPROVAL_PATH = '/api/v1/auto-approval';

/** What API v1 and the CLI always show: clients of the owner connect without approval (BE-103). */
export const ALWAYS_ON_AUTO_APPROVAL = { enabled: true, mcpIds: null } as const;
