import { z } from 'zod';

export const actionDefinitions = {
  'relays.read': { description: 'Read Relays', includes: [] },
  'relays.manage': { description: 'Create and unpair Relays or issue pairing tokens', includes: ['relays.read'] },
  'mcps.read': { description: 'Read MCPs and tools', includes: [] },
  'mcps.manage': { description: 'Manage MCP exposure, input logging and tool review', includes: ['mcps.read'] },
  'mcps.configure': { description: 'Add MCPs and read, change or remove their configuration', includes: ['mcps.read'] },
  'clients.read': { description: 'Read clients', includes: [] },
  'clients.manage': { description: 'Update and remove clients', includes: ['clients.read'] },
  'api_keys.read': { description: 'Read API keys', includes: [] },
  'api_keys.manage': { description: 'Create, update and remove API keys', includes: ['api_keys.read'] },
  'users.read': { description: 'Read users and their tool access', includes: [] },
  'users.manage': { description: 'Add, update, invite and remove users', includes: ['users.read'] },
  'mcp_tool_groups.read': { description: 'Read MCP tool groups', includes: [] },
  'mcp_tool_groups.manage': {
    description: 'Create, update and remove MCP tool groups',
    includes: ['mcp_tool_groups.read'],
  },
  'activity.read': { description: 'Read tool call activity', includes: [] },
  'integrations.read': { description: 'Read integrations and public addresses', includes: [] },
  'roles.read': { description: 'Read roles', includes: [] },
  'roles.manage': { description: 'Create, update and remove roles', includes: ['roles.read'] },
  'roles.assign': { description: 'Assign roles to users', includes: ['roles.read'] },
} as const;

export type Action = keyof typeof actionDefinitions;
export const actionSchema = z.enum(Object.keys(actionDefinitions) as Action[]);

/** Returns the requested actions and their included actions without duplicates. */
export function expandActions(actions: readonly Action[]): Action[] {
  const expanded = new Set(actions);
  for (const action of expanded) {
    const includedActions: readonly Action[] = actionDefinitions[action].includes;
    for (const included of includedActions) {
      expanded.add(included);
    }
  }
  return [...expanded];
}

/** Expands only action names known to this version of the Hub. */
export function expandSavedActions(saved: readonly string[]): Action[] {
  const known: Action[] = [];
  for (const name of saved) {
    const action = actionSchema.safeParse(name);
    if (action.success) {
      known.push(action.data);
    }
  }
  return expandActions(known).sort();
}

declare module 'fastify' {
  interface FastifyContextConfig {
    action?: Action | 'owner_only';
  }
}
