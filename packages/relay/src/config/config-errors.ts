export const configErrors = {
  /** No ephemeral key is available for decrypting a supplied secret. */
  managedEncryptionKeyUnavailable: (): Error => new Error('The Relay encryption key is not available.'),
  /** Ownership must be readable before references can be expanded. */
  invalidManagedProvenance: (): Error => new Error('hub-mcps.json cannot be read. MCPs with references cannot start.'),
  /** The ownership file existed before, so without it an MCP from the Hub would look like a local one. */
  missingManagedProvenance: (): Error =>
    new Error(
      'hub-mcps.json is missing. Restore it from a backup. Or check the address of each MCP in mcp.json, and then create hub-mcps.json with {"mcps":{}}.',
    ),
  /** A referenced environment variable is not set. */
  missingEnvironmentVariable: (variable: string, name: string): Error =>
    new Error(`Missing environment variable ${variable} for MCP ${name}.`),
  /** The MCP name does not match the required form. */
  invalidMcpName: (): Error =>
    new Error(
      'MCP name must be 1 to 40 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
    ),
  /** The entry does not select exactly one transport. */
  invalidMcpEntry: (): Error => new Error('An MCP entry must be an object with exactly one of url or command.'),
  /** The URL entry has invalid settings. */
  invalidUrlEntry: (): Error =>
    new Error('A URL entry accepts only url (string), type (http or sse) and headers (string values).'),
  /** The MCP URL is not a valid HTTP or HTTPS URL. */
  invalidMcpUrl: (): Error => new Error('MCP URL must be a valid HTTP or HTTPS URL.'),
  /** The MCP has an invalid HTTP header name or value. */
  invalidMcpHeaders: (cause: unknown): Error => new Error('MCP headers contain an invalid name or value.', { cause }),
  /** The command entry has invalid settings. */
  invalidCommandEntry: (): Error =>
    new Error('A command entry accepts only command (string), args (strings) and env (string values).'),
  /** The configuration is not valid JSON. */
  invalidConfigJson: (location: string): Error => new Error(`mcp.json is not valid JSON${location}.`),
  /** The MCP server map is not an object. */
  invalidServerMap: (): Error => new Error('mcpServers must be an object.'),
};
