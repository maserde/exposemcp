export const identityConstants = {
  proofAlgorithm: 'EdDSA',
  /** The random values prevent reuse, so clocks may differ, for example after a computer wakes up. */
  clockToleranceSeconds: 300,
} as const;

export const HUB_IDENTITY = 'hub';

/** The Hub sends at most this many key changes, and a Relay accepts at most this many (BE-73). */
export const MAX_HUB_KEY_CHANGES = 100;
