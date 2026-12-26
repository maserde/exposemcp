export const identityConstants = {
  proofAlgorithm: 'EdDSA',
  /** The random values prevent reuse, so clocks may differ, for example after a computer wakes up. */
  clockToleranceSeconds: 300,
} as const;

export const HUB_IDENTITY = 'hub';
