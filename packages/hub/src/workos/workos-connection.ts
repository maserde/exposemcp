import { WorkOS } from '@workos-inc/node';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import { HttpProblem } from '../http/problem.ts';
import type { IntegrationSettings, Integrations } from '../settings/integrations.ts';

const TIMEOUT_MS = 10_000;
const MAX_CLIENT_PAGES = 10;

/** Another address of the WorkOS API. Only used in tests. */
export interface WorkOsApi {
  apiHostname: string;
  port: number;
  https: boolean;
}

export interface McpUser {
  userId: string;
  clientId: string;
}

const clientAppsSchema = z.object({
  data: z.array(
    z.object({
      client_id: z.string(),
      name: z.string(),
      redirect_uris: z.array(z.object({ uri: z.string() })).nullish(),
    }),
  ),
  list_metadata: z.object({ after: z.string().nullish() }),
});

const metadataSchema = z.looseObject({ issuer: z.string(), jwks_uri: z.string() });

interface Connection {
  settings: IntegrationSettings<'workos'>;
  sdk: WorkOS;
  keys: ReturnType<typeof createRemoteJWKSet>;
}

/** Everything that the Hub asks WorkOS. The settings can change while the Hub runs. */
export class WorkOsConnection {
  readonly #integrations: Integrations;
  readonly #api: WorkOsApi | undefined;
  readonly #logger: Logger;
  #current: Connection | undefined;

  constructor(integrations: Integrations, logger: Logger, api?: WorkOsApi) {
    this.#integrations = integrations;
    this.#logger = logger;
    this.#api = api;
  }

  /** The official SDK, set up with the current settings. */
  async sdk(): Promise<WorkOS> {
    return (await this.#connect()).sdk;
  }

  async authkitUrl(): Promise<string> {
    return (await this.#connect()).settings.authkitUrl;
  }

  /** Checks a token that AuthKit issued for exactly one MCP. Returns null if the token is not valid. */
  async verifyMcpToken(token: string, audience: string): Promise<McpUser | null> {
    const { settings, keys } = await this.#connect();
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'],
        issuer: settings.authkitUrl,
        audience,
        clockTolerance: 30,
        requiredClaims: ['exp', 'sub', 'client_id'],
      });
      // Tokens for AI agents come from the same issuer, but they do not belong to a person.
      if (payload.sub_profile === 'ai_agent') {
        return null;
      }
      return { userId: payload.sub!, clientId: String(payload.client_id) };
    } catch (error) {
      if (!isInvalidToken(error)) {
        throw this.#unavailable('Could not check a token', error);
      }
      this.#logger.info({ event: 'token_refused', audience, error }, 'Refused a token that is not valid');
      return null;
    }
  }

  async authorizationServerMetadata(): Promise<Record<string, unknown>> {
    return this.#ask('Could not read the AuthKit metadata', async ({ settings }) => readMetadata(settings.authkitUrl));
  }

  /** Finds the name and the redirect addresses of a client app, so the owner can check them (BE-09). */
  async findClientApp(clientId: string): Promise<{ name: string; redirectUris: string[] } | null> {
    return this.#ask('Could not read the client apps', async ({ sdk }) => {
      let after: string | undefined;
      for (let page = 0; page < MAX_CLIENT_PAGES; page++) {
        // The SDK has no option for `registration_types`, and leaves out these clients without it.
        const { data: body } = await sdk.get('/connect/applications', {
          query: { registration_types: 'dynamic', limit: 100, order: 'desc', ...(after && { after }) },
        });
        const { data, list_metadata } = clientAppsSchema.parse(body);
        const app = data.find(({ client_id }) => client_id === clientId);
        if (app) {
          return { name: app.name, redirectUris: (app.redirect_uris ?? []).map(({ uri }) => uri) };
        }
        if (!list_metadata.after) {
          return null;
        }
        after = list_metadata.after;
      }
      return null;
    });
  }

  /** Reads the verified email and the public profile used for the first local link. */
  async findUser(userId: string) {
    return this.#ask('Could not read a user', async ({ sdk }) => {
      const { email, emailVerified, firstName, lastName, profilePictureUrl } = await sdk.userManagement.getUser(userId);
      const name = [firstName, lastName].filter(Boolean).join(' ');
      return { email, emailVerified, name: name || null, pictureUrl: profilePictureUrl ?? null };
    });
  }

  /** Tests new settings before they are saved (BE-11). */
  async test(settings: IntegrationSettings<'workos'>): Promise<void> {
    try {
      await readMetadata(settings.authkitUrl);
      await this.#createSdk(settings).userManagement.listUsers({ limit: 1 });
    } catch (error) {
      this.#logger.warn(
        { event: 'integration_test_failed', integration: 'workos', error },
        'The WorkOS settings do not work',
      );
      throw new HttpProblem(
        422,
        'integration_test_failed',
        `WorkOS did not accept these settings: ${error instanceof Error ? error.message : error}`,
      );
    }
  }

  async #ask<T>(failure: string, run: (connection: Connection) => Promise<T>): Promise<T> {
    const connection = await this.#connect();
    return run(connection).catch((error: unknown) => {
      throw this.#unavailable(failure, error);
    });
  }

  async #connect(): Promise<Connection> {
    const settings = await this.#integrations.find('workos');
    if (!settings) {
      throw new HttpProblem(503, 'setup_needed', 'WorkOS is not set up yet. Run "hub setup" in the Hub container.');
    }
    if (this.#current && JSON.stringify(this.#current.settings) === JSON.stringify(settings)) {
      return this.#current;
    }
    this.#current = {
      settings,
      sdk: this.#createSdk(settings),
      keys: createRemoteJWKSet(new URL('/oauth2/jwks', settings.authkitUrl), { timeoutDuration: TIMEOUT_MS }),
    };
    return this.#current;
  }

  #createSdk({ apiKey, clientId }: IntegrationSettings<'workos'>): WorkOS {
    return new WorkOS({ apiKey, clientId, timeout: TIMEOUT_MS, ...this.#api });
  }

  #unavailable(message: string, error: unknown): HttpProblem {
    this.#logger.error({ event: 'workos_failed', error }, message);
    return new HttpProblem(503, 'integration_unavailable', 'WorkOS cannot be reached at the moment. Try again later.');
  }
}

async function readMetadata(authkitUrl: string) {
  const response = await fetch(new URL('/.well-known/oauth-authorization-server', authkitUrl), {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`AuthKit answered with status ${response.status}`);
  }
  const metadata = metadataSchema.parse(await response.json());
  // Tokens name this address as their issuer, so a different one would refuse every token later.
  if (metadata.issuer !== authkitUrl) {
    throw new Error(`AuthKit says that its address is ${metadata.issuer}`);
  }
  return metadata;
}

/** All other errors mean that the keys of AuthKit could not be read. */
function isInvalidToken(error: unknown): boolean {
  return [
    errors.JWTClaimValidationFailed,
    errors.JWTExpired,
    errors.JWTInvalid,
    errors.JWSInvalid,
    errors.JWSSignatureVerificationFailed,
    errors.JWKSNoMatchingKey,
    errors.JOSEAlgNotAllowed,
  ].some((type) => error instanceof type);
}
