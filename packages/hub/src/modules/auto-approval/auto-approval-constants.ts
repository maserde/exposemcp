import type { LogEvent } from '@exposemcp/shared';

export const autoApprovalAuditEvents = { clientAdmitted: 'client_admitted' } as const;

export const autoApprovalLogEvents = {
  clientRecognized: { event: 'client_recognized', message: 'A known client app registered again' },
  autoApprovalOn: { event: 'auto_approval_on', message: 'New client apps of the owner get access without waiting' },
  autoApprovalOff: { event: 'auto_approval_off', message: 'New client apps must wait for approval' },
  clientNotAdmitted: {
    event: 'client_not_admitted',
    message: 'The MCP has no known tools yet',
  },
  clientAdmitted: {
    event: autoApprovalAuditEvents.clientAdmitted,
    message: 'A client app was admitted',
  },
} as const satisfies Record<string, LogEvent>;

export const AUTO_APPROVAL_SETTING = 'auto_approval';
export const MAX_AUTO_APPROVAL_MCPS = 100;
export const AUTO_APPROVAL_PATH = '/api/v1/auto-approval';
