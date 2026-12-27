import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { databaseErrorCodes } from '@exposemcp/hub/db/db-constants.ts';
import type { HubIdentityStore } from '@exposemcp/hub/identity/hub-identity-store.ts';
import type { PublicAddresses } from '@exposemcp/hub/modules/external-resources/public-addresses.ts';
import type { EncryptionPublicKey, ManagementLevel, relayPairingResponseSchema } from '@exposemcp/shared';
import { HUB_IDENTITY, MINUTE_MS, type PublicKey, verifyProof } from '@exposemcp/shared';
import type { Logger } from 'pino';
import type { z } from 'zod';
import type { PairingTokenRepository } from './pairing-token-repository.ts';
import type { RelayConnections } from './relay-connections.ts';
import type { Relay, RelayRepository } from './relay-repository.ts';
import {
  PAIRING_TOKEN_MINUTES,
  PAIRING_TOKEN_RANDOM_BYTES,
  relayNameConflict,
  relaysLogEvents,
} from './relays-constants.ts';
import { relayErrors } from './relays-errors.ts';

type PairedRelay = z.infer<typeof relayPairingResponseSchema>;

export interface RelayState extends Omit<Relay, 'publicKey'> {
  status: 'online' | 'offline';
  managementLevel: ManagementLevel | null;
  encryptionKey: EncryptionPublicKey | null;
}

export interface RelayPairingToken {
  token: string;
  relayId: string;
  expiresAt: string;
}

export interface RelayServiceOptions {
  relays: RelayRepository;
  pairingTokens: PairingTokenRepository;
  connections: RelayConnections;
  identity: HubIdentityStore;
  addresses: PublicAddresses;
  logger: Logger;
}

/** Adds, pairs and unpairs Relays, and changes keys (BE-26, BE-27). */
export class RelayService {
  private readonly options: RelayServiceOptions;

  constructor(options: RelayServiceOptions) {
    this.options = options;
  }

  /** Returns saved Relays with live connection status and pairing timestamps. */
  async list(): Promise<RelayState[]> {
    return (await this.options.relays.list()).map((relay) => this.toResponse(relay));
  }

  /** Returns the Relay's management state or throws if its ID is unknown. */
  async get(relayId: string): Promise<RelayState> {
    return this.toResponse(await this.find(relayId));
  }

  /** Creates an unpaired Relay and reports a duplicate name as a domain error. */
  async create(name: string): Promise<RelayState> {
    const { relays, logger } = this.options;
    const relay = await relays.create({ id: `rly_${randomUUID()}`, name }).catch((error: unknown) => {
      if (
        error instanceof Error &&
        'code' in error &&
        ((error.code === databaseErrorCodes.postgresUniqueViolation &&
          'constraint' in error &&
          error.constraint === relayNameConflict.postgresConstraint) ||
          (error.code === databaseErrorCodes.sqliteUniqueViolation &&
            error.message === relayNameConflict.sqliteMessage))
      ) {
        throw relayErrors.nameTaken(name);
      }
      throw error;
    });
    logger.info(
      { event: relaysLogEvents.relayCreated.event, relayId: relay.id, name },
      relaysLogEvents.relayCreated.message,
    );
    return this.toResponse(relay);
  }

  /** Creates a one-time token to pair a Relay, or to give an existing Relay a new key. */
  async createPairingToken(relayId: string): Promise<RelayPairingToken> {
    const { pairingTokens, logger } = this.options;
    await this.find(relayId);
    const token = `pair_${randomBytes(PAIRING_TOKEN_RANDOM_BYTES).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + PAIRING_TOKEN_MINUTES * MINUTE_MS);
    await pairingTokens.create({ id: `ptk_${randomUUID()}`, relayId, tokenHash: hash(token), expiresAt });
    logger.info(
      { event: relaysLogEvents.pairingTokenCreated.event, relayId, expiresAt },
      relaysLogEvents.pairingTokenCreated.message,
    );
    return { token, relayId, expiresAt: expiresAt.toISOString() };
  }

  /** Consumes a pairing token, saves the Relay key, disconnects its open connections, and returns the Hub public key. */
  async pair(token: string, publicKey: PublicKey): Promise<PairedRelay> {
    const { pairingTokens, identity, logger } = this.options;
    const relayId = await pairingTokens.use(hash(token), new Date());
    if (!relayId) {
      throw relayErrors.invalidPairingToken();
    }
    await this.setPublicKey(relayId, publicKey);
    logger.info({ event: relaysLogEvents.relayPaired.event, relayId }, relaysLogEvents.relayPaired.message);
    return { relayId, hubPublicKey: identity.current.keyPair.publicKey };
  }

  /** Saves a Relay key change authorized by its current key, disconnecting open connections only when the key changes. */
  async changePublicKey(relayId: string, publicKey: PublicKey, proof: string, onSaved?: () => void): Promise<void> {
    const { connections, logger, relays } = this.options;
    const current = (await this.find(relayId)).publicKey;
    // The Relay repeats the request if it did not get the first answer. Then the change is already done.
    if (current?.x === publicKey.x) {
      return;
    }
    const refused = relayErrors.keyChangeRefused();
    if (!current) {
      throw refused;
    }
    try {
      await verifyProof(proof, current, {
        issuer: relayId,
        audience: HUB_IDENTITY,
        purpose: 'change_key',
        newKey: publicKey.x,
      });
    } catch (error) {
      logger.warn(
        { event: relaysLogEvents.relayKeyChangeRefused.event, relayId, error },
        relaysLogEvents.relayKeyChangeRefused.message,
      );
      throw refused;
    }
    if (!(await relays.setPublicKey(relayId, publicKey, current))) {
      if ((await this.find(relayId)).publicKey?.x === publicKey.x) {
        return;
      }
      throw refused;
    }
    onSaved?.();
    connections.disconnect(relayId);
    logger.info({ event: relaysLogEvents.relayKeyChanged.event, relayId }, relaysLogEvents.relayKeyChanged.message);
  }

  /** Removes the Relay, its MCPs, and pairing tokens, closes connections, and reconciles public addresses. */
  async unpair(relayId: string, onSaved?: () => void): Promise<void> {
    const { relays, connections, logger } = this.options;
    if (!(await relays.delete(relayId))) {
      throw relayErrors.relayNotFound(relayId);
    }
    onSaved?.();
    connections.disconnect(relayId);
    logger.info({ event: relaysLogEvents.relayUnpaired.event, relayId }, relaysLogEvents.relayUnpaired.message);
    await this.options.addresses.updateOrFail(null);
  }

  /** Rotates the Hub key and disconnects Relays so they reconnect with the new identity. */
  async rotateHubKey(): Promise<void> {
    const { identity, connections, logger } = this.options;
    await identity.rotate();
    connections.disconnectAll();
    logger.info({ event: relaysLogEvents.hubKeyChanged.event }, relaysLogEvents.hubKeyChanged.message);
  }

  /** The old key stops working at once, so an open connection with it is closed. */
  private async setPublicKey(relayId: string, publicKey: PublicKey): Promise<void> {
    if (!(await this.options.relays.setPublicKey(relayId, publicKey))) {
      throw relayErrors.relayNotFound(relayId);
    }
    this.options.connections.disconnect(relayId);
  }

  /** Returns the saved Relay or throws the service's not-found error. */
  private async find(relayId: string): Promise<Relay> {
    const relay = await this.options.relays.findById(relayId);
    if (!relay) {
      throw relayErrors.relayNotFound(relayId);
    }
    return relay;
  }

  /** Adds live connection status and management level without including the Relay's public key in the owner response. */
  private toResponse({ id, name, pairedAt, createdAt, updatedAt }: Relay): RelayState {
    return {
      id,
      name,
      status: this.options.connections.isOnline(id) ? ('online' as const) : ('offline' as const),
      managementLevel: this.options.connections.managementLevel(id),
      encryptionKey: this.options.connections.encryptionKey(id),
      pairedAt,
      createdAt,
      updatedAt,
    };
  }
}

/** The token is long and random, so a plain hash is enough to protect it in the database. */
function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
