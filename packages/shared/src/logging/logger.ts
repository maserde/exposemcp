import pino, { type Logger, type LoggerOptions } from 'pino';
import { appendLogLine } from './daily-file.ts';
import { loggingDiagnosticMessages } from './logging-constants.ts';

const sensitiveFields = ['token', 'authorization', 'privateKey', 'password', 'secret', 'apiKey'];
const redact = sensitiveFields.flatMap((field) => [field, `*.${field}`]);

interface LogLevelField {
  level: string;
}

export interface LoggerConfig {
  service: string;
  dir: string;
  level?: LoggerOptions['level'];
  /** Supplies the clock for log entry timestamps when callers need to override real time. */
  now?: () => Date;
  toStdout?: boolean;
}

/** Serializes real exceptions while leaving already sanitized diagnostic objects intact. */
function serializeError(error: unknown): unknown {
  return error instanceof Error ? pino.stdSerializers.errWithCause(error) : error;
}

/** Creates a redacting logger that writes daily app logs and optionally mirrors entries to stdout. */
export function createLogger({ service, dir, level = 'info', now, toStdout = true }: LoggerConfig): Logger {
  const destination = {
    [pino.symbols.needsMetadataGsym]: true,
    lastTime: '',
    /** Appends a serialized entry to the daily app log and reports file write failures to stderr. */
    write(line: string): void {
      if (toStdout) {
        process.stdout.write(line);
      }
      try {
        // Pino includes the surrounding JSON quotes in the timestamp metadata.
        appendLogLine(dir, 'app', this.lastTime.slice(1, -1), line);
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : 'unknown';
        process.stderr.write(loggingDiagnosticMessages.appLogWriteFailed(code));
      }
    },
  };

  return pino(
    {
      base: { service },
      level,
      timestamp: now ? () => `,"time":"${now().toISOString()}"` : pino.stdTimeFunctions.isoTime,
      messageKey: 'message',
      errorKey: 'error',
      formatters: { level: (label: string): LogLevelField => ({ level: label }) },
      serializers: { error: serializeError },
      redact,
    },
    destination,
  );
}
