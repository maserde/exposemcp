export const serviceIdentifiers = {
  macLabel: 'dev.exposemcp.relay',
  linuxUnit: 'exposemcp-relay.service',
} as const;

export const MAX_SERVICE_STOP_POLLS = 60;
export const SERVICE_STOP_POLL_INTERVAL_MS = 500;
