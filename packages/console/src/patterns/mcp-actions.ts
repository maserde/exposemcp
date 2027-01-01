import { changes } from '@exposemcp/console/data/source.ts';
import { can, db, domain, holdersOf, relayOf, urlOf } from '@exposemcp/console/data/store.ts';
import type { Mcp } from '@exposemcp/console/data/types.ts';
import { change, refreshLater } from '@exposemcp/console/lib/change.ts';
import { confirm, copy, plural } from '@exposemcp/console/lib/ui.ts';
import type { MenuItem } from '@exposemcp/console/ui/RowMenu.vue';

/** Asks, then exposes an MCP. */
export function makePublic(m: Mcp): void {
  const people = holdersOf(m.id).length;
  const hostname = m.hostname ?? `mcp-${m.name}.${domain()}`;
  const callers = people ? `${plural(people, 'caller')} can use it right away.` : 'Nobody has access yet.';
  confirm({
    title: `Make ${m.name} public?`,
    body: `It gets the address ${hostname}. Only callers with access can use it. ${
      seesCallers() ? callers : 'Your role cannot see everybody who has access.'
    }`,
    action: 'Make public',
    run: () => change(() => changes().updateMcp(m, { exposed: true }), `${m.name} is public`),
  });
}
/** Hides an MCP and offers undo. */
export const makePrivate = (m: Mcp): Promise<boolean> =>
  change(() => changes().updateMcp(m, { exposed: false }), `${m.name} is private. Its access rules are kept.`, {
    undo: () => void change(() => changes().updateMcp(m, { exposed: true })),
  });

/** Tells if the person sees everybody who can call an MCP. */
export const seesCallers = (): boolean =>
  ['clients.read', 'users.read', 'api_keys.read', 'mcp_tool_groups.read'].every(can);
/** Tells if the record can go. The Hub refuses this while the Relay still offers the MCP. */
export const canForget = (m: Mcp): boolean => can('mcps.manage') && (m.uninstalled || m.status === 'offline');

/** Why the Hub cannot change this MCP on its Relay, or null. */
export function lockReason(m: Mcp): string | null {
  const relay = relayOf(m.relayId);
  if (!relay || m.uninstalled) {
    return 'The Relay no longer offers this MCP.';
  }
  if (relay.status === 'offline') {
    return `Relay ${relay.name} is offline. Connect it before you change this MCP.`;
  }
  if (relay.managementLevel === 'off') {
    return `Relay ${relay.name} does not let the Hub change its MCPs.`;
  }
  if (relay.managementLevel !== 'all' && m.config?.kind === 'command') {
    return `Relay ${relay.name} lets the Hub change only MCPs with an address.`;
  }
  return null;
}
/** Asks, then takes an MCP out of the Relay configuration. */
export function uninstall(m: Mcp): void {
  confirm({
    title: `Uninstall ${m.name}?`,
    body: `This deletes it from mcp.json on ${relayOf(m.relayId)?.name}. The Hub keeps its record and access rules until you forget it.`,
    action: 'Uninstall',
    danger: true,
    run: async () => {
      const isSaved = await change(() => changes().uninstallMcp(m), `${m.name} is uninstalled`);
      refreshLater();
      return isSaved;
    },
  });
}
/** Asks, then deletes the Hub record of an MCP. */
export function forget(m: Mcp): void {
  const n = holdersOf(m.id).length;
  confirm({
    title: `Forget ${m.name}?`,
    body: `The Hub deletes its record and all access to it. ${seesCallers() ? `${plural(n, 'caller')} will lose access. ` : ''}This cannot be undone.`,
    action: 'Forget MCP',
    danger: true,
    run: async () => {
      const isSaved = await change(() => changes().forgetMcp(m), `${m.name} is forgotten`);
      if (isSaved) {
        location.hash = 'mcps';
      }
      return isSaved;
    },
  });
}
/** Returns the actions that are possible for an MCP now. */
export function menuFor(m: Mcp): MenuItem[] {
  const items: MenuItem[] = [
    {
      label: 'Open',
      run: () => {
        location.hash = `mcp-${m.id}`;
      },
    },
  ];
  if (m.exposed) {
    items.push({ label: 'Copy address', run: () => void copy(urlOf(m), 'Copied address') });
  }
  if (can('mcps.manage') && !m.uninstalled) {
    items.push(
      m.exposed
        ? { label: 'Make private', run: () => void makePrivate(m) }
        : { label: 'Make public', run: () => makePublic(m) },
    );
  }
  if (can('mcps.configure') && !lockReason(m)) {
    items.push({ label: 'Uninstall', danger: true, run: () => uninstall(m) });
  }
  if (canForget(m)) {
    items.push({ label: 'Forget', danger: true, run: () => forget(m) });
  }
  return items;
}
/** Tells if another MCP of this Relay already has this name. */
export const nameTaken = (name: string, relayId: string): boolean =>
  db.mcps.some((m) => m.name === name && m.relayId === relayId);
