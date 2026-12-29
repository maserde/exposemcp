export const cliErrors = {
  /** Another restore owns the active-file marker, or was interrupted before removing it. */
  restoreInProgress: (marker: string): Error =>
    new Error(
      `A Relay restore marker already exists at "${marker}". Check that no restore is running, delete this file, and run the restore again.`,
    ),
  /** The Relay has no data to export. */
  noRelayDataToExport: (): Error => new Error('There is no Relay data to export.'),
  /** An exported file could not be decoded or contains a NUL. */
  invalidExportFile: (name: string): Error => new Error(`The export has an invalid ${name} file.`),
  /** The export contains an invalid environment file. */
  invalidExportEnv: (): Error => new Error('The export contains an invalid .env file.'),
  /** A noninteractive pairing or management level raise requires explicit acceptance of the risks. */
  riskFlagRequired: (): Error => new Error('Nothing was changed. Add --accept-risks if you accept this.'),
  /** The owner did not accept the risks. */
  risksNotAccepted: (): Error => new Error('Nothing was changed.'),
  /** Management accepts at most one valid level. */
  invalidManagementLevel: (): Error => new Error('Use no argument or one management level: off, url or all.'),
  /** Refuses an empty or dash-prefixed positional value. */
  invalidOperand: (name: string): Error => new Error(`Give a non-empty ${name} that does not start with a dash.`),
  /** Requires a non-empty request ID. */
  requestIdRequired: (): Error => new Error('Give a non-empty ID with --request.'),
};
