export const mcpSecretLimits = { valueChars: 8192, encryptedChars: 16384, items: 50 } as const;
export const mcpSecretAlgorithms = { alg: 'ECDH-ES', enc: 'A256GCM' } as const;
export const mcpSecretMessages = {
  nul: 'A secret must not contain a NUL character.',
  unreadable: 'The secret could not be read. Read the Relay key again and repeat.',
  duplicate: 'Give each secret only once.',
  addressReference: 'Use references only in the address path or query.',
} as const;
