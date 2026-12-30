export const ACCESS_OPTIONS = ['mcp', 'tool', 'future-tools'] as const;

/** Some AI apps refuse a longer tool name (BE-102). */
export const MAX_LINK_TOOL_NAME_CHARS = 64;

/** What every form of "hub clients auto-approve" says (BE-103). */
export const AUTO_APPROVAL_EXPLANATION = `Clients that the owner logs in to get access at once. This cannot be turned off.
Other people need an entry on the users list: "hub users allow <email> --mcp <mcp>".
To limit one client use "hub clients access <id> --mcp <mcp>", and to block it use "hub clients revoke <id>".`;

export const MAX_ACTIVITY_RESULT_ROWS = 1000;
export const DEFAULT_ACTIVITY_RESULT_ROWS = 50;
export const MAX_ACTIVITY_TIMESTAMP_MS = 8.64e15;
export const MAX_API_KEY_DAYS = 3650;
export const DEFAULT_TERMINAL_COLUMNS = 80;
