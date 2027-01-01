import { db, domain, forgetMcp, holdersOf, hub, relayOf, setExposed, urlOf } from '@exposemcp/console/data/store.ts';
import type { Mcp } from '@exposemcp/console/data/types.ts';
import { confirm, copy, plural, toast } from '@exposemcp/console/lib/ui.ts';
import type { MenuItem } from '@exposemcp/console/ui/RowMenu.vue';

/** Asks, then exposes an MCP. */
export function makePublic(m: Mcp): void {
  const people = holdersOf(m.id).length;
  m.hostname ??= `mcp-${m.name}.${domain()}`;
  confirm({
    title: `Make ${m.name} public?`,
    body: `It gets the address ${m.hostname}. Only callers with access can use it. ${people ? `${plural(people, 'caller')} can use it right away.` : 'Nobody has access yet.'}`,
    action: 'Make public',
    run: () => {
      setExposed(m, true);
      toast(`${m.name} is public`);
    },
  });
}
/** Hides an MCP and offers undo. */
export function makePrivate(m: Mcp): void {
  setExposed(m, false);
  toast(`${m.name} is private. Its access rules are kept.`, { undo: () => setExposed(m, true) });
}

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
    run: () => {
      setExposed(m, false);
      m.uninstalled = true;
      m.status = 'offline';
      toast(`${m.name} is uninstalled`);
    },
  });
}
/** Asks, then deletes the Hub record of an MCP. */
export function forget(m: Mcp): void {
  const n = holdersOf(m.id).length;
  confirm({
    title: `Forget ${m.name}?`,
    body: `The Hub deletes its record and all access to it. ${plural(n, 'caller')} will lose access. This cannot be undone.`,
    action: 'Forget MCP',
    danger: true,
    run: () => {
      forgetMcp(m.id);
      location.hash = 'mcps';
      toast(`${m.name} is forgotten`);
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
  if (!hub.canChange) {
    return items;
  }
  if (m.uninstalled) {
    return [...items, { label: 'Forget', danger: true, run: () => forget(m) }];
  }
  items.push(
    m.exposed
      ? { label: 'Make private', run: () => makePrivate(m) }
      : { label: 'Make public', run: () => makePublic(m) },
  );
  if (!lockReason(m)) {
    items.push({ label: 'Uninstall', danger: true, run: () => uninstall(m) });
  }
  return items;
}
/** Tells if another MCP already has this name. */
export const nameTaken = (name: string): boolean => db.mcps.some((m) => m.name === name);
