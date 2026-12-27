import { CallError, callErrorCodes, RELAY_PROTOCOL_VERSION } from '@exposemcp/shared';

export const hubConnectionErrors = {
  /** The Hub and Relay use different protocol versions. */
  unsupportedProtocolVersion: (protocolVersion: number): Error =>
    new Error(`The Hub uses protocol version ${protocolVersion}. This Relay needs version ${RELAY_PROTOCOL_VERSION}.`),
  /** The connection of a waiting MCP operation ended before its turn. */
  managementConnectionLost: (): Error => new Error('The Hub connection ended before the MCP operation started.'),
  /** The Relay failed to run a call without a platform error. */
  unexpectedCallFailure: (): CallError =>
    new CallError(callErrorCodes.internalError, 'The Relay could not run the call.'),
};
