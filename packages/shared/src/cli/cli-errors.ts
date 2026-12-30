export const cliInputErrors = {
  /** Refuses an option that would overwrite an earlier value. */
  duplicate: (flag: string): Error => new Error(`Use '${flag}' only once.`),
  /** Refuses a value that could be mistaken for another option. */
  dashValue: (flag: string): Error => new Error(`A value for '${flag}' must not start with a dash.`),
  /** Refuses an empty part in a list that is separated by commas. */
  emptyValuePart: (flag: string): Error => new Error(`A value for '${flag}' must not be empty. Check the commas.`),
};
