export const privateFileErrors = {
  /** The private file is invalid. */
  damagedFile: (file: string): Error => new Error(`The file ${file} is damaged`),
  /** Another process holds the lock, or it stopped before it could remove the lock. */
  lockedFile: (file: string, lock: string): Error =>
    new Error(`Another process changes ${file}. Try again. If this stays, delete ${lock} and repeat.`),
};
