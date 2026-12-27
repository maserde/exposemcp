import { randomUUID } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  createPrivateFile,
  fileSystemErrorCodes,
  managedEntrySchema,
  mcpEntrySchema,
  mcpReferenceNames,
  mcpSecretAddress,
  readPrivateFile,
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

/** Reads the ownership file or returns null when it has not been created. */
export function readProvenance(file: string): Promise<Provenance | null> {
  return readPrivateFile(file, provenanceSchema);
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

/** Removes absent and inactive records after the configuration commit. */
export function cleanProvenance(
  provenance: Provenance,
  servers: Record<string, unknown>,
  file: string | null,
): Provenance {
  return {
    mcps: Object.fromEntries(
      Object.entries(provenance.mcps).flatMap(([name, record]) => {
        if (!Object.hasOwn(servers, name)) {
          return [];
        }
        const part = selectManagedPart(servers[name], record, file);
        return [[name, part ?? committedManagedPart(record, file) ?? record]];
      }),
    ),
  };
}

/** Writes ownership privately and atomically without leaving a staging file behind. */
export async function writeProvenance(file: string, data: Provenance | null): Promise<void> {
  if (!data) {
    await rm(file, { force: true });
    return;
  }
  const temporary = [file, randomUUID(), 'next'].join('.');
  try {
    await createPrivateFile(temporary, data);
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}
