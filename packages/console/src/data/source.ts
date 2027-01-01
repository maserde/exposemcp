import type { Changes } from './changes.ts';
import type { Activity, Mcp, Result } from './types.ts';

export interface CallFilter {
  credentialId?: string;
  mcpId?: string;
  result?: Result;
  /** Only calls after this time. */
  from?: number;
}

export interface CallPage {
  items: Activity[];
  nextCursor: string | null;
}

/** What the pages read only when somebody looks at it. */
export interface Source {
  /** Reads tool calls, newest first. */
  calls: (filter: CallFilter, limit: number, cursor?: string) => Promise<CallPage>;
  /** Reads the configuration of an MCP from its Relay, and saves it in the MCP. */
  readConfiguration: (mcp: Mcp) => Promise<void>;
  /** Reads the lists of the Hub again. */
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  changes: Changes;
}

let current: Source | undefined;
/** Sets where the data comes from: sample data or a Hub. */
export const setSource = (source: Source): void => {
  current = source;
};
/** Returns where the data comes from. */
export const source = (): Source => current!;
/** Returns what can change the data. */
export const changes = (): Changes => current!.changes;
