export const fileSystemErrorCodes = {
  notFound: 'ENOENT',
  alreadyExists: 'EEXIST',
  permissionDenied: 'EACCES',
} as const;

export const fileSystemModes = {
  ownerOnlyFileMode: 0o600,
} as const;
