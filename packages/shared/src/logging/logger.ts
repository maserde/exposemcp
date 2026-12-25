import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import pino, { type Logger, type LoggerOptions } from 'pino';

const sensitiveFields = ['token', 'authorization', 'privateKey', 'password', 'secret', 'apiKey'];
const redact = sensitiveFields.flatMap((field) => [field, `*.${field}`]);

export interface LoggerConfig {
  service: string;
  dir: string;
  level?: LoggerOptions['level'];
  now?: () => Date;
}

export function createLogger({ service, dir, level = 'info', now }: LoggerConfig): Logger {
  const destination = {
    [pino.symbols.needsMetadataGsym]: true,
    lastTime: '',
    write(line: string) {
      process.stdout.write(line);
      try {
        // Pino provides the JSON timestamp, including its opening quote.
        const date = this.lastTime.slice(1, 11);
        appendFileSync(join(dir, `app-${date}.log`), line, { mode: 0o600 });
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : 'unknown';
        process.stderr.write(`Could not write app log file (${code}).\n`);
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
      formatters: { level: (label) => ({ level: label }) },
      serializers: { error: pino.stdSerializers.errWithCause },
      redact,
    },
    destination,
  );
}
