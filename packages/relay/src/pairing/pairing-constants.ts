import type { LogEvent } from '@exposemcp/shared';

export const pairingLogEvents = {
  waitingForPairing: {
    event: 'waiting_for_pairing',
    message: 'Waiting for setup. Pair this Relay with "npx @exposemcp/relay pair <hub address>"',
  },
  managementLevelChanged: {
    event: 'management_level_changed',
    message: 'Changed the management level',
  },
  readFailed: {
    event: 'pairing_failed',
    message: 'Could not read the pairing. Pair this Relay again with "npx @exposemcp/relay pair"',
  },
} as const satisfies Record<string, LogEvent>;

export const PAIRING_HTTP_TIMEOUT_MS = 30_000;
