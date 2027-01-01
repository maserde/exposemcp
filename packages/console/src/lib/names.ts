/** The names that the Hub accepts for Relays, MCPs and MCP tool groups. */
const RESOURCE_NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** Returns the problem of a name, or an empty text. */
export const resourceNameError = (name: string): string =>
  RESOURCE_NAME.test(name) ? '' : 'Use 1 to 40 lowercase letters, numbers and dashes, such as my-notes.';
