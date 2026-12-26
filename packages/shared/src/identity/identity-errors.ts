export const identityErrors = {
  /** A proof claim did not match the expected subject. */
  wrongProofClaim: (name: string): Error => new Error(`The proof has a wrong "${name}"`),
};
