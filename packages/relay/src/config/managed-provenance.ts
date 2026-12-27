import { stat } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { readPairing } from '@exposemcp/relay/pairing/pairing.ts';
import type { RelayPaths } from '@exposemcp/relay/paths.ts';
import {
  fileSystemErrorCodes,
  managedEntrySchema,
  mcpEntrySchema,
  mcpReferenceNames,
  mcpSecretAddress,
  readPrivateFile,
  replacePrivateFile,
  secretNameSchema,
  secretValueSchema,
} from '@exposemcp/shared';
import { z } from 'zod';
import { configErrors } from './config-errors.ts';

const partSchema = z.object({
  entry: managedEntrySchema,
  secrets: z.record(secretNameSchema, secretValueSchema).optional(),
});
const recordSchema = partSchema.extend({ previous: partSchema.optional(), commitFile: z.string().optional() });
const provenanceSchema = z.object({ mcps: z.record(z.string(), recordSchema) });
export type Provenance = z.output<typeof provenanceSchema>;
export type ManagedPart = z.output<typeof partSchema>;
export type ProvenanceRecord = z.output<typeof recordSchema>;
export type Environment = Record<string, string | undefined>;
export interface ProvenanceSnapshot {
  provenance: Provenance | null;
  configFile: string | null;
  unavailable?: boolean;
}

/** Reads the ownership file, or returns null before the first MCP from the Hub. Afterwards, a missing file is an error. */
export async function readProvenance({
  hubMcps,
  pairing,
}: Pick<RelayPaths, 'hubMcps' | 'pairing'>): Promise<Provenance | null> {
  const provenance = await readPrivateFile(hubMcps, provenanceSchema);
  if (!provenance && (await readPairing(pairing))?.hubMcpsSaved) {
    throw configErrors.missingManagedProvenance();
  }
  return provenance;
}

/** Parses ownership bytes without including supplied content in errors. */
export function parseProvenance(text: string): Provenance {
  try {
    const result = provenanceSchema.safeParse(JSON.parse(text));
    if (result.success) {
      return result.data;
    }
  } catch {
    // A parser error may include the supplied text.
  }
  throw configErrors.invalidManagedProvenance();
}

/** Drops pending fields and omits secrets when none are saved. */
function stablePart({ entry, secrets }: ManagedPart): ManagedPart {
  return { entry, ...(secrets && Object.keys(secrets).length && { secrets }) };
}

/** Identifies a staged config across rename, including a secret-only change with identical text. */
export async function configFileIdentity(file: string): Promise<string | null> {
  try {
    const { dev, ino } = await stat(file, { bigint: true });
    return [dev, ino].join(':');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === fileSystemErrorCodes.notFound) {
      return null;
    }
    throw error;
  }
}

/** Tells if the config file of the last change was not put in place yet. */
function isCommitPending({ commitFile }: ProvenanceRecord, file: string | null): boolean {
  return commitFile !== undefined && commitFile !== file;
}

/** Selects the managed values that belong to the current file and exact raw entry. */
export function selectManagedPart(
  raw: unknown,
  record: ProvenanceRecord | undefined,
  file: string | null,
): ManagedPart | undefined {
  if (!record) {
    return undefined;
  }
  const newMatches = isDeepStrictEqual(raw, record.entry);
  const { previous } = record;
  const previousMatches = previous !== undefined && isDeepStrictEqual(raw, previous.entry);
  const newIsActive = newMatches && !isCommitPending(record, file);
  if (previousMatches && !newIsActive) {
    return stablePart(previous);
  }
  return newMatches ? stablePart(record) : undefined;
}

/** Chooses the committed side for a locally changed entry. */
export function committedManagedPart(
  record: ProvenanceRecord | undefined,
  file: string | null,
): ManagedPart | undefined {
  if (!record) {
    return undefined;
  }
  if (record.previous && isCommitPending(record, file)) {
    return stablePart(record.previous);
  }
  return stablePart(record);
}

/** Finds an own record without inheriting names such as constructor. */
export function managedRecord(provenance: Provenance | null, name: string): ProvenanceRecord | undefined {
  return provenance && Object.hasOwn(provenance.mcps, name) ? provenance.mcps[name] : undefined;
}

/** Supplies scoped values or refuses unclassified references when ownership is unreadable. */
export function entryEnvironment(
  raw: unknown,
  locals: Environment,
  name: string,
  snapshot: ProvenanceSnapshot,
): Environment {
  if (snapshot.unavailable && mcpReferenceNames(JSON.stringify(raw)).length) {
    throw configErrors.invalidManagedProvenance();
  }
  const record = managedRecord(snapshot.provenance, name);
  const managed = selectManagedPart(raw, record, snapshot.configFile);
  if (managed) {
    return managed.secrets ?? {};
  }
  const parsed = mcpEntrySchema.safeParse(raw);
  const committed = committedManagedPart(record, snapshot.configFile);
  const sameAddress =
    parsed.success && committed && mcpSecretAddress(parsed.data) === mcpSecretAddress(committed.entry)
      ? committed
      : undefined;
  return sameAddress ? { ...locals, ...sameAddress.secrets } : locals;
}

/**
 * Removes inactive records after the configuration commit. An MCP that is absent from mcp.json loses its secrets, but
 * its record stays: if the entry comes back, it still must not use local values.
 */
export function cleanProvenance(
  provenance: Provenance,
  servers: Record<string, unknown>,
  file: string | null,
): Provenance {
  return {
    mcps: Object.fromEntries(
      Object.entries(provenance.mcps).map(([name, record]) => {
        if (!Object.hasOwn(servers, name)) {
          return [name, { entry: (committedManagedPart(record, file) ?? record).entry }];
        }
        const part = selectManagedPart(servers[name], record, file);
        return [name, part ?? committedManagedPart(record, file) ?? record];
      }),
    ),
  };
}

/** Writes ownership privately and in one step. */
export function writeProvenance(file: string, data: Provenance): Promise<void> {
  return replacePrivateFile(file, data);
}
