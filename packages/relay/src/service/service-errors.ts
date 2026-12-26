export const serviceErrors = {
  /** The login service failed to stop. */
  relayDidNotStop: (failure: unknown): Error =>
    new Error('The Relay did not stop. Try again in a minute.', { cause: failure }),
  /** The Relay service is limited to the current login. */
  lingerEnableFailed: (username: string, cause: unknown): Error =>
    new Error(
      `The Relay runs, but only while you are logged in. To change this: sudo loginctl enable-linger ${username}`,
      { cause },
    ),
  /** The host does not support the start command. */
  unsupportedStartPlatform: (): Error => new Error('"start" supports macOS and Linux. Use "run" on this system.'),
};
