import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import {
  CallError,
  type CallErrorCode,
  callErrorCodes,
  MAX_OPEN_CALLS,
  RELAY_PROTOCOL_VERSION,
} from '@exposemcp/shared';

export const relayErrors = {
  /** The Relay does not speak the MCP management protocol. */
  managementNotSupported: (): HttpProblem =>
    new HttpProblem(409, 'relay_management_not_supported', 'This Relay does not support MCP management.'),
  /** The Relay cannot accept a new operation right now. */
  managementUnavailable: (): HttpProblem =>
    new HttpProblem(503, 'relay_offline', 'The Relay is not available for MCP management.'),
  /** A change was sent but its outcome cannot be confirmed. */
  managementUnknown: (): HttpProblem =>
    new HttpProblem(
      502,
      'relay_change_unknown',
      'The change may have been made. Nothing was repeated. Check the current state before trying again.',
    ),

  /** The Relay has the maximum open calls. */
  tooManyOpenCalls: (relayId: string): CallError =>
    new CallError(callErrorCodes.tooManyCalls, `The Relay ${relayId} already has ${MAX_OPEN_CALLS} open calls.`),
  /** The client cancelled the tool call. */
  clientCancelled: (): CallError => new CallError(callErrorCodes.cancelled, 'The client cancelled the call.'),
  /** The Relay and Hub use different protocol versions. */
  unsupportedProtocolVersion: (protocolVersion: number): Error =>
    new Error(`The Relay uses protocol version ${protocolVersion}. This Hub needs version ${RELAY_PROTOCOL_VERSION}.`),
  /** The connecting Relay is not paired. */
  relayNotPaired: (): Error => new Error('The Relay is not paired'),
  /** The connection closed during authentication. */
  closedDuringIdentityCheck: (): Error => new Error('The connection closed during the identity check'),
  /** The Relay reported a platform call failure. */
  reportedCallFailure: (code: CallErrorCode, message: string): CallError => new CallError(code, message),
  /** The connection was lost with a call in flight. */
  connectionLost: (relayId: string): CallError =>
    new CallError(
      callErrorCodes.connectionLost,
      `The connection to the Relay ${relayId} was lost. The tool may already have run.`,
    ),
  /** The Relay is not connected. */
  offline: (relayId: string): CallError =>
    new CallError(callErrorCodes.relayOffline, `The Relay ${relayId} is not connected.`),

  /** A Relay already uses this name. */
  nameTaken: (name: string): HttpProblem =>
    new HttpProblem(409, 'relay_name_taken', `A Relay named "${name}" already exists.`),
  /** The pairing token cannot be used. */
  invalidPairingToken: (): HttpProblem =>
    new HttpProblem(
      401,
      'pairing_token_invalid',
      'The pairing token is unknown, expired or already used. Create a new one in the Hub.',
    ),
  /** The current Relay key did not sign the change. */
  keyChangeRefused: (): HttpProblem =>
    new HttpProblem(403, 'key_change_refused', 'The current key of the Relay did not sign this change.'),
  /** No Relay has this ID. */
  relayNotFound: (relayId: string): HttpProblem =>
    new HttpProblem(404, 'relay_not_found', `There is no Relay with the ID "${relayId}".`),
};
