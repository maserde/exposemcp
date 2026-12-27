export const managedEntryLimits = { addressChars: 2048, headerValueChars: 4096, headers: 50 } as const;

export const managedEntryMessages = {
  addressLength: 'Use an address with at most 2048 characters.',
  addressProtocol: 'Use an HTTP or HTTPS address.',
  addressCredentials: 'The address must not include a username or password.',
  variableReference: 'Environment references are not allowed.',
  headerCount: 'Use at most 50 headers.',
  headerValueLength: 'Use a header value with at most 4096 characters.',
  invalidHeader: 'Use a valid HTTP header name and value.',
  secretHeader: 'Secret headers are not supported yet.',
} as const;

export const managedSecretHeaders: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
]);
