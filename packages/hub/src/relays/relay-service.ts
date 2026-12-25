import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HUB_IDENTITY, type PublicKey, verifyProof } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import type { PairingTokenRepository } from '../db/pairing-token-repository.ts';
import type { Relay, RelayRepository } from '../db/relay-repository.ts';
import type { PublicAddresses } from '../external-resources/public-addresses.ts';
import { HttpProblem } from '../http/problem.ts';
import type { HubIdentityStore } from '../identity/hub-identity-store.ts';
import type { RelayConnections } from './relay-connections.ts';

const PAIRING_TOKEN_MINUTES = 15;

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
  readonly #options: RelayServiceOptions;

  constructor(options: RelayServiceOptions) {
    this.#options = options;
  }

  async list() {
    return (await this.#options.relays.list()).map((relay) => this.#toResponse(relay));
  }

  async get(relayId: string) {
    return this.#toResponse(await this.#find(relayId));
  }

  async create(name: string) {
    const { relays, logger } = this.#options;
    if ((await relays.list()).some((relay) => relay.name === name)) {
      throw new HttpProblem(409, 'relay_name_taken', `A Relay named "${name}" already exists.`);
    }
    const relay = await relays.create({ id: `rly_${randomUUID()}`, name });
    logger.info({ event: 'relay_created', relayId: relay.id, name }, 'Created a Relay');
    return this.#toResponse(relay);
  }

  /** Creates a one-time token to pair a Relay, or to give an existing Relay a new key. */
  async createPairingToken(relayId: string) {
    const { pairingTokens, logger } = this.#options;
    await this.#find(relayId);
    const token = `pair_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(Date.now() + PAIRING_TOKEN_MINUTES * 60_000);
    await pairingTokens.create({ id: `ptk_${randomUUID()}`, relayId, tokenHash: hash(token), expiresAt });
    logger.info({ event: 'pairing_token_created', relayId, expiresAt }, 'Created a pairing token');
    return { token, relayId, expiresAt: expiresAt.toISOString() };
  }

  async pair(token: string, publicKey: PublicKey) {
    const { pairingTokens, identity, logger } = this.#options;
    const relayId = await pairingTokens.use(hash(token), new Date());
    if (!relayId) {
      throw new HttpProblem(
        401,
        'pairing_token_invalid',
        'The pairing token is unknown, expired or already used. Create a new one in the Hub.',
      );
    }
    await this.#setPublicKey(relayId, publicKey);
    logger.info({ event: 'relay_paired', relayId }, 'Paired a Relay');
    return { relayId, hubPublicKey: identity.current.keyPair.publicKey };
  }

  /** A planned key change: the current key of the Relay signs the new one. */
  async changePublicKey(relayId: string, publicKey: PublicKey, proof: string): Promise<void> {
    const { logger } = this.#options;
    const current = (await this.#find(relayId)).publicKey;
    // The Relay repeats the request if it did not get the first answer. Then the change is already done.
    if (current?.x === publicKey.x) {
      return;
    }
    const refused = new HttpProblem(
      403,
      'key_change_refused',
      'The current key of the Relay did not sign this change.',
    );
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
      logger.warn({ event: 'relay_key_change_refused', relayId, error }, 'Refused a key change of a Relay');
      throw refused;
    }
    await this.#setPublicKey(relayId, publicKey);
    logger.info({ event: 'relay_key_changed', relayId }, 'Changed the key of a Relay');
  }

  /** Removes a Relay. Its open connection closes at once. */
  async unpair(relayId: string): Promise<void> {
    const { relays, connections, logger } = this.#options;
    if (!(await relays.delete(relayId))) {
      throw notFound(relayId);
    }
    connections.disconnect(relayId);
    logger.info({ event: 'relay_unpaired', relayId }, 'Unpaired a Relay');
    await this.#options.addresses.updateOrFail(null);
  }

  async rotateHubKey(): Promise<void> {
    const { identity, connections, logger } = this.#options;
    await identity.rotate();
    connections.disconnectAll();
    logger.info({ event: 'hub_key_changed' }, 'Changed the key of the Hub');
  }

  /** The old key stops working at once, so an open connection with it is closed. */
  async #setPublicKey(relayId: string, publicKey: PublicKey): Promise<void> {
    if (!(await this.#options.relays.setPublicKey(relayId, publicKey))) {
      throw notFound(relayId);
    }
    this.#options.connections.disconnect(relayId);
  }

  async #find(relayId: string): Promise<Relay> {
    const relay = await this.#options.relays.findById(relayId);
    if (!relay) {
      throw notFound(relayId);
    }
    return relay;
  }

  #toResponse({ id, name, pairedAt, createdAt, updatedAt }: Relay) {
    return {
      id,
      name,
      status: this.#options.connections.isOnline(id) ? ('online' as const) : ('offline' as const),
      pairedAt,
      createdAt,
      updatedAt,
    };
  }
}

function notFound(relayId: string): HttpProblem {
  return new HttpProblem(404, 'relay_not_found', `There is no Relay with the ID "${relayId}".`);
}

/** The token is long and random, so a plain hash is enough to protect it in the database. */
function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
