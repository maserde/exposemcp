export const cliErrors = {
  /** The Relay has no data to export. */
  noRelayDataToExport: (): Error => new Error('There is no Relay data to export.'),
  /** An exported file could not be decoded or contains a NUL. */
  invalidExportFile: (name: string): Error => new Error(`The export has an invalid ${name} file.`),
  /** The export contains an invalid environment file. */
  invalidExportEnv: (): Error => new Error('The export contains an invalid .env file.'),
  /** A noninteractive pairing requires explicit acceptance of the risks. */
  riskFlagRequired: (): Error => new Error('Nothing was changed. Add --accept-risks if you accept this.'),
  /** The owner did not accept the pairing risks. */
  risksNotAccepted: (): Error => new Error('Nothing was changed.'),
  /** The command does not accept the replace option. */
  unexpectedReplaceOption: (): Error => new Error("Unknown option '--replace'"),
};
