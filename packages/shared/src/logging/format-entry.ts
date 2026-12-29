import { terminalText } from '@exposemcp/shared/cli/program.ts';
import type { LogEntry } from './reader.ts';

/** Formats one terminal-safe log line without repeating the request ID used to select it. */
export function formatLogEntry({
  time,
  level,
  service,
  event,
  message,
  requestId: _requestId,
  ...details
}: LogEntry): string {
  return [
    time,
    level,
    service,
    event,
    message,
    ...Object.entries(details).map(
      ([name, value]) => `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}`,
    ),
  ]
    .map((part) => terminalText(String(part ?? '')))
    .join('  ');
}
