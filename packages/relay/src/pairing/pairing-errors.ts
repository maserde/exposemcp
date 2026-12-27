export const pairingErrors = {
  /** The exported Relay pairing is invalid. */
  invalidExportPairing: (): Error => new Error('The export has an invalid relay.json file.'),
  /** The Relay has no saved pairing. */
  relayNotPaired: (): Error => new Error('This Relay is not paired.'),
  /** Someone paired the Relay again while its key was changing. */
  pairingChanged: (): Error => new Error('The pairing changed at the same time. The new pairing was kept.'),
  /** The Hub URL does not use an allowed protocol. */
  invalidHubUrl: (): Error => new Error('The address of the Hub must start with https://'),
  /** The request could not reach the Hub. */
  hubUnreachable: (origin: string, cause: unknown): Error =>
    new Error(`Could not reach the Hub at ${origin}.`, { cause }),
  /** The Hub returned a structured problem for the request. */
  hubReportedProblem: (detail: string, code: string, requestId: string): Error =>
    new Error(`${detail} (${code}, requestId ${requestId})`),
  /** The Hub rejected the request without a recognized problem body. */
  hubRejectedRequest: (origin: string, status: number): Error =>
    new Error(`The Hub at ${origin} answered with status ${status}.`),
};
