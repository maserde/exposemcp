import { BlockList } from 'node:net';
import {
  launchSchema,
  mcpNameSchema,
  type PrivateAddress,
  privateAddressSchema,
  readPrivateFile,
  replacePrivateFile,
} from '@mcp-platform/shared';
import { z } from 'zod';

const dockerHost = 'host.docker.internal';
const addressFormat = 'Use host:port with an IPv4 address or host.docker.internal. DNS names and IPv6 are not allowed.';
const portFormat = 'The port must be one integer from 1 to 65535.';
const loopbackReason = 'Loopback addresses cannot be approved.';
const blockedRanges = [
  ['0.0.0.0', 8, 'The 0.0.0.0/8 range is reserved and cannot be approved.'],
  ['127.0.0.0', 8, loopbackReason],
  ['224.0.0.0', 4, 'Multicast addresses cannot be approved.'],
  ['169.254.0.0', 16, 'Link-local addresses, including cloud metadata, cannot be approved.'],
] as const;
const blocked = blockedRanges.map(([host, prefix, reason]) => {
  const range = new BlockList();
  range.addSubnet(host, prefix);
  return { range, reason };
});
const privateRanges = new BlockList();
privateRanges.addSubnet('10.0.0.0', 8);
privateRanges.addSubnet('172.16.0.0', 12);
privateRanges.addSubnet('192.168.0.0', 16);
privateRanges.addSubnet('100.64.0.0', 10);

/** Return the reason a host cannot be reached, independent of approvals. */
function refusedReason(host: string): string | undefined {
  return blocked.find(({ range }) => range.check(host))?.reason;
}

/** Check whether this host can be approved. */
function needsApproval(host: string): boolean {
  return host === dockerHost || privateRanges.check(host);
}

/** Explain why a syntactically valid host cannot be an exception. */
function blockedReason(host: string): string | undefined {
  return (
    refusedReason(host) ??
    (needsApproval(host)
      ? undefined
      : 'A public address does not need approval. Only private addresses can be approved.')
  );
}

/** Classify a normalized HTTP(S) URL without resolving DNS names. */
export function urlAddressPolicy(url: URL): { address: PrivateAddress } | { reason: string } | undefined {
  const host = url.hostname.replace(/\.$/, '');
  if (host.startsWith('[')) {
    return { reason: 'IPv6 addresses are not supported for MCP URLs.' };
  }
  const reason = refusedReason(host);
  if (host === 'localhost' || reason === loopbackReason) {
    return { reason: '"localhost" is the Relay container itself. Use host.docker.internal for this machine.' };
  }
  if (reason) {
    return { reason };
  }
  if (needsApproval(host)) {
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    return port === 0 ? { reason: portFormat } : { address: { host, port } };
  }
  return undefined;
}

/** Identify an exact destination for duplicate detection. */
function addressKey({ host, port }: PrivateAddress): string {
  return `${host}:${port}`;
}

const addressList = launchSchema.shape.allow
  .refine((list) => list.every(({ host }) => blockedReason(host) === undefined))
  .refine((list) => new Set(list.map(addressKey)).size === list.length);
// Zod drops __proto__ in records. Reject the file instead of dropping a stored key.
const noProtoKey = z
  .unknown()
  .refine((value) => !value || typeof value !== 'object' || !Object.hasOwn(value, '__proto__'));
const approvalsSchema = noProtoKey.pipe(
  z.strictObject({
    addresses: noProtoKey.pipe(z.record(mcpNameSchema, addressList)),
  }),
);

/** Check a destination before storing or removing it. */
function validateAddress(value: PrivateAddress): PrivateAddress {
  const result = privateAddressSchema.safeParse(value);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new Error(field === 'port' ? portFormat : addressFormat, { cause: result.error });
  }
  const reason = blockedReason(result.data.host);
  if (reason) {
    throw new Error(reason);
  }
  return result.data;
}

/** Check the shared MCP name rules without requiring a config entry. */
function validateMcp(mcp: string): void {
  const result = mcpNameSchema.safeParse(mcp);
  if (!result.success) {
    throw new Error(
      'MCP name must be 1 to 40 lowercase letters, digits or hyphens, and start and end with a letter or digit.',
      { cause: result.error },
    );
  }
}

/** Parse one CLI destination without resolving any names. */
export function parseAddress(text: string): PrivateAddress {
  const [host, port, extra] = text.split(':');
  if (!host || port === undefined || extra !== undefined) {
    throw new Error(addressFormat);
  }
  return validateAddress({ host, port: /^[0-9]+$/.test(port) ? Number(port) : Number.NaN });
}

/** Read current approvals; only a missing file represents an empty store. */
export async function readApprovals(file: string): Promise<z.output<typeof approvalsSchema>> {
  return (await readPrivateFile(file, approvalsSchema)) ?? { addresses: {} };
}

/** Add an exact destination once, preserving approvals for other destinations. */
export async function approveAddress(file: string, mcp: string, address: PrivateAddress): Promise<void> {
  validateMcp(mcp);
  const approved = validateAddress(address);
  const approvals = await readApprovals(file);
  const list = Object.hasOwn(approvals.addresses, mcp) ? (approvals.addresses[mcp] ?? []) : [];
  if (list.some((item) => addressKey(item) === addressKey(approved))) {
    return;
  }
  const next = launchSchema.shape.allow.safeParse([...list, approved]);
  if (!next.success) {
    throw new Error('This MCP has reached the Launcher limit for approved addresses. Revoke one first.', {
      cause: next.error,
    });
  }
  approvals.addresses[mcp] = next.data;
  await replacePrivateFile(file, approvals);
}

/** Remove an exact destination and report whether anything changed. */
export async function revokeAddress(file: string, mcp: string, address: PrivateAddress): Promise<boolean> {
  validateMcp(mcp);
  const revoked = validateAddress(address);
  const approvals = await readApprovals(file);
  if (!Object.hasOwn(approvals.addresses, mcp)) {
    return false;
  }
  const list = approvals.addresses[mcp] ?? [];
  const remaining = list.filter((item) => addressKey(item) !== addressKey(revoked));
  if (remaining.length === list.length) {
    return false;
  }
  if (remaining.length > 0) {
    approvals.addresses[mcp] = remaining;
  } else {
    delete approvals.addresses[mcp];
  }
  await replacePrivateFile(file, approvals);
  return true;
}
