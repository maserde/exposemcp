/** A structured log event identifier. */
export interface LogEventName {
  readonly event: string;
}

/** A structured log event and its fixed human-readable message. */
export interface LogEvent extends LogEventName {
  readonly message: string;
}
