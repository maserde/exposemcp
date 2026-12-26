export const privateFileErrors = {
  /** The private file is invalid. */
  damagedFile: (file: string): Error => new Error(`The file ${file} is damaged`),
};
