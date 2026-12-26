export const relayLogEvents = {
  started: { event: 'relay_started', message: 'The Relay started' },
} as const;

export const relayConstants = {
  connectionPath: '/api/v1/relay-connection',
} as const;
