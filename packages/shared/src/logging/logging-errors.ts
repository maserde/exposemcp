export const loggingErrors = {
  /** The follower setting is not a positive integer. */
  invalidPositiveInteger: (name: string): Error => new Error(`${name} must be a positive integer.`),
  /** The follower poll interval exceeds the maximum. */
  pollIntervalTooLong: (): Error => new Error('pollIntervalMs cannot exceed 60000.'),
  /** The log entry does not have the required UTC timestamp. */
  invalidTimestamp: (): Error =>
    new Error('The log entry time must be an ISO timestamp in UTC, at most nanosecond precision.'),
  /** The log entry is not exactly one JSON line. */
  invalidJsonLine: (): Error => new Error('A log entry must contain exactly one JSON line.'),
  /** The daily log path is not a regular file. */
  dailyLogNotRegularFile: (): Error => new Error('The daily log path is not a regular file.'),
  /** The retention period is invalid. */
  invalidRetentionDays: (type: string): Error => new Error(`Invalid retention days for ${type}.`),
  /** The retention cutoff could not be computed. */
  invalidRetentionCutoff: (type: string): Error => new Error(`Invalid retention cutoff for ${type}.`),
};
