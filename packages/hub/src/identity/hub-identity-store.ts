import {
  createKeyPair,
  createPrivateFile,
  hubKeyChangeSchema,
  keyPairSchema,
  readPrivateFile,
  replacePrivateFile,
  signHubKeyChange,
} from '@exposemcp/shared';
import { z } from 'zod';

const hubIdentitySchema = z.object({ keyPair: keyPairSchema, keyChanges: z.array(hubKeyChangeSchema) });
export type HubIdentity = z.infer<typeof hubIdentitySchema>;

/**
 * Keeps the key pair of the Hub in a file, outside the database, so a leaked database is not enough to act as the Hub (BE-26).
 * The key and its changes are in one file, so they always belong together.
 */
export class HubIdentityStore {
  private readonly file: string;
  private currentIdentity: HubIdentity;

  private constructor(file: string, identity: HubIdentity) {
    this.file = file;
    this.currentIdentity = identity;
  }

  /** Returns null if the Hub has no key. The caller decides if a new one is safe, because it is never replaced silently (BE-27). */
  static async load(file: string): Promise<HubIdentityStore | null> {
    const identity = await readPrivateFile(file, hubIdentitySchema);
    return identity && new HubIdentityStore(file, identity);
  }

  /** Creates and persists a new Hub identity with no previous key changes. */
  static async create(file: string): Promise<HubIdentityStore> {
    const identity: HubIdentity = { keyPair: await createKeyPair(), keyChanges: [] };
    await createPrivateFile(file, identity);
    return new HubIdentityStore(file, identity);
  }

  /** Returns the active Hub identity, including any saved key changes. */
  get current(): HubIdentity {
    return this.currentIdentity;
  }

  /** Changes the key. Paired Relays accept the new key, because the old one signs it. */
  async rotate(): Promise<void> {
    const { keyPair: old, keyChanges } = this.currentIdentity;
    const keyPair = await createKeyPair();
    const next = { keyPair, keyChanges: [...keyChanges, await signHubKeyChange(old, keyPair.publicKey)] };
    await replacePrivateFile(this.file, next);
    this.currentIdentity = next;
  }
}
