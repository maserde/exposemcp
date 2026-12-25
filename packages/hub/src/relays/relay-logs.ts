import { appendLogLine, type LogEntry } from '@mcp-platform/shared';

/**
 * Saves log lines of a Relay next to the logs of the Hub (BE-34).
 * The Hub sets the Relay ID itself, and uses its own date for the file, so a Relay cannot write in the name of another
 * one or into a file that the cleanup never reaches.
 */
export function saveRelayLogs(dir: string, relayId: string, entries: LogEntry[]): void {
  const now = new Date().toISOString();
  for (const entry of entries) {
    appendLogLine(dir, 'relay', now, JSON.stringify({ ...entry, service: 'relay', relayId }));
  }
}
