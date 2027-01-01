/** Names that also work as a part of a hostname: 1 to 40 characters. */
const HOSTNAME_LABEL = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
/** Some AI apps refuse longer tool names. */
export const MAX_TOOL_NAME_CHARS = 64;
export const MAX_GROUP_LABEL_CHARS = 100;

/** Returns the problem of a slug or a prefix, or an empty text. */
export const nameError = (name: string): string =>
  HOSTNAME_LABEL.test(name) ? '' : 'Use 1 to 40 lowercase letters, numbers or dashes.';

/** Returns the prefixes that more than one MCP uses. */
export const repeated = (prefixes: string[]): string[] => [
  ...new Set(prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)),
];

/** Writes the name of a tool as a group link shows it. */
export const linkToolName = (prefix: string, tool: string): string => `${prefix}_${tool}`;

/** Returns the tool names that are too long for some AI apps. */
export const longNames = (names: string[]): string[] => names.filter((name) => name.length > MAX_TOOL_NAME_CHARS);
