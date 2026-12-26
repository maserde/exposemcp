export const hubErrors = {
  /** Activity retention must be a positive integer. */
  invalidActivityDays: (): Error => new Error('ACTIVITY_DAYS must be a whole number of at least 1.'),
};
