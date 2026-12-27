export const managedEntryLimits = {
  addressChars: 2048,
  headerNameChars: 256,
  headerValueChars: 4096,
  headers: 50,
} as const;

export const managedEntryMessages = {
  entryKind: 'Use exactly one of url or command.',
  transport: 'Use http or sse for the type.',
  addressLength: 'Use an address with at most 2048 characters.',
  addressProtocol: 'Use an HTTP or HTTPS address.',
  addressCredentials: 'The address must not include a username or password.',
  headerCount: 'Use at most 50 headers.',
  headerNameLength: 'Use a header name with at most 256 characters.',
  headerValueLength: 'Use a header value with at most 4096 characters.',
  invalidHeader: 'Use a valid HTTP header name and value.',
  secretHeader: 'Use a secret reference in this header.',
} as const;

export const managedSecretHeaders: ReadonlySet<string> = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
]);

export const managedCommandLimits = {
  commandChars: 1024,
  arguments: 100,
  argumentChars: 4096,
  variables: 100,
  variableNameChars: 256,
  variableValueChars: 4096,
} as const;
export const managedCommandMessages = {
  command: 'Use a program without NUL characters or secret references.',
  argumentList: 'Use a list of arguments.',
  argument: 'Arguments must not contain NUL characters.',
  environment: 'Environment values must not contain NUL characters.',
  name: 'Use a valid environment variable name with at most 256 characters.',
  variableCount: 'Use at most 100 environment variables.',
} as const;
