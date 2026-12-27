export const fileSystemErrorCodes = {
  notFound: 'ENOENT',
  alreadyExists: 'EEXIST',
  permissionDenied: 'EACCES',
} as const;

export const fileSystemModes = {
  ownerOnlyFileMode: 0o600,
  ownerOnlyDirectoryMode: 0o700,
  ownerOnlyUmask: 0o077,
  permissionBitsMask: 0o777,
} as const;

export const fileLockLimits = { waitMs: 5000, retryMs: 20 } as const;
