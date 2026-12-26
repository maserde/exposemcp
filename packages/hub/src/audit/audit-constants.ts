import type { LogEvent, LogEventName } from '@exposemcp/shared';

export const auditAppLogEvents = {
  auditInputsInvalid: { event: 'audit_inputs_invalid', message: 'Could not serialize audit inputs as JSON' },
  auditInputsEncryptionFailed: { event: 'audit_inputs_encryption_failed', message: 'Could not encrypt audit inputs' },
  auditDetailsInvalid: { event: 'audit_details_invalid', message: 'Could not serialize owner audit details as JSON' },
  writeFailed: { event: 'audit_log_write_failed' },
} as const satisfies Record<'auditInputsInvalid' | 'auditInputsEncryptionFailed' | 'auditDetailsInvalid', LogEvent> & {
  writeFailed: LogEventName;
};

export const auditActors = {
  localCli: 'local_cli',
  owner: 'owner',
  user: 'user',
  autoApproval: 'auto_approval',
  relay: 'relay',
} as const;
export type AuditActor = (typeof auditActors)[keyof typeof auditActors];

export const auditFileLogEvents = {
  toolCalled: { event: 'tool_called', message: 'A client called a tool' } satisfies LogEvent,
  ownerChangeMessage: 'Recorded an owner change',
  userChangeMessage: 'Recorded a user change',
  clientDisconnected: 'client_disconnected',
} as const;

export const MAX_AUDIT_INPUT_BYTES = 16 * 1024;

export const UTF8_CONTINUATION_MASK = 0xc0;
export const UTF8_CONTINUATION_PREFIX = 0x80;
