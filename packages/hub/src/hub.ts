import { createHash, timingSafeEqual } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { openDatabase } from './db/database.ts';
import { migrateToLatest } from './db/migrate.ts';
import { PairingTokenRepository } from './db/pairing-token-repository.ts';
import { RelayRepository } from './db/relay-repository.ts';
import { HttpProblem } from './http/problem.ts';
import { createHttpServer, createPublicServer } from './http/public-server.ts';
import { HubIdentityStore } from './identity/hub-identity-store.ts';
import type { HubPaths } from './paths.ts';
import { RelayConnections } from './relays/relay-connections.ts';
import { registerRelayOwnerRoutes } from './relays/relay-routes.ts';
import { RelayService } from './relays/relay-service.ts';

export interface HubOptions {
  paths: HubPaths;
  logger: Logger;
  /** Temporary access for phase 1. Phase 2 replaces it with credentials (BE-09) and one hostname for each MCP (BE-39). */
  test: { key: string | undefined; relay: string | undefined; mcp: string | undefined };
}

export interface Hub {
  publicServer: FastifyInstance;
  /** Listens only on a local socket. Whoever can reach it already controls the Hub (BE-16). */
  ownerServer: FastifyInstance;
  close: () => Promise<void>;
}

export async function createHub({ paths, logger, test }: HubOptions): Promise<Hub> {
  const db = openDatabase(paths.database);
  await migrateToLatest(db);
  const relays = new RelayRepository(db);
  const identity = await loadIdentity(paths, relays);
  const connections = new RelayConnections({
    identity: () => identity.current,
    findPublicKey: async (relayId) => (await relays.findById(relayId))?.publicKey ?? null,
    logger,
  });
  const relayService = new RelayService({
    relays,
    pairingTokens: new PairingTokenRepository(db),
    connections,
    identity,
    logger,
  });

  const publicServer = createPublicServer({
    relays: connections,
    relayService,
    logger,
    authenticate: async (request) => checkTestKey(request, test.key),
    findTarget: async () => {
      const relay = (await relays.list()).find(({ name }) => name === test.relay);
      if (!relay || !test.mcp) {
        throw new HttpProblem(404, 'mcp_not_found', 'No MCP is exposed at this address.');
      }
      return { relayId: relay.id, mcp: test.mcp };
    },
  });
  const ownerServer = createHttpServer(logger);
  registerRelayOwnerRoutes(ownerServer, relayService, connections);

  return {
    publicServer,
    ownerServer,
    close: async () => {
      await Promise.all([publicServer.close(), ownerServer.close()]);
      await db.destroy();
      await rm(paths.ownerSocket, { force: true });
    },
  };
}

/** Creates the first key only when no Relay is paired yet, so a lost key is never replaced silently (BE-27). */
async function loadIdentity({ identity: file }: HubPaths, relays: RelayRepository): Promise<HubIdentityStore> {
  const identity = await HubIdentityStore.load(file);
  if (identity) {
    return identity;
  }
  if ((await relays.list()).some(({ publicKey }) => publicKey)) {
    throw new Error(
      `The key of the Hub is missing (${file}). Restore it from a backup. Or run "hub identity create", and then pair every Relay again.`,
    );
  }
  return HubIdentityStore.create(file);
}

function checkTestKey({ headers }: FastifyRequest, key: string | undefined): string {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  if (key && timingSafeEqual(digest(headers.authorization ?? ''), digest(`Bearer ${key}`))) {
    return 'test_key';
  }
  throw new HttpProblem(401, 'unauthenticated', 'A valid credential is needed.');
}
