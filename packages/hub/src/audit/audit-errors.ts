export const auditErrors = {
  /** The daily audit log could not be written. */
  dailyLogWriteFailed: (type: string, cause: unknown): Error =>
    new Error(`Could not write the ${type} daily log`, { cause }),
  /** The audit data cannot be represented as JSON. */
  invalidJson: (): Error => new Error('Audit data is not JSON.'),
};
