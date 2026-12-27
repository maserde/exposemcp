import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { IntegrationSettings, Integrations } from '@exposemcp/hub/settings/integrations.ts';
import { settingsLogEvents } from '@exposemcp/hub/settings/settings-constants.ts';
import { integrationErrors, setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import { type LogEvent, SECOND_MS } from '@exposemcp/shared';
import { type User, WorkOS } from '@workos-inc/node';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  MAX_CLIENT_PAGES,
  MCP_TOKEN_CLOCK_TOLERANCE_SECONDS,
  WORKOS_CLIENT_PAGE_SIZE,
  WORKOS_TIMEOUT_MS,
  workosLogEvents,
} from './workos-constants.ts';
import { safeProviderError } from './workos-error-details.ts';
import { workosErrors } from './workos-errors.ts';

/** The profile of a WorkOS user, as the users list stores it. */
export interface UserProfile {
  name: string | null;
  pictureUrl: string | null;
}

export interface AuthKitMcpIdentity {
  userId: string;
  clientId: string;
  issuedAt: string | null;
}

interface AuthKitProfile {
  email: string;
  emailVerified: boolean;
  name: string | null;
  pictureUrl: string | null;
}

interface WorkOsClientApp {
  name: string;
  redirectUris: string[];
}

/** Another address of the WorkOS API. Only used in tests. */
export interface WorkOsApi {
  apiHostname: string;
  port: number;
  https: boolean;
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

type AuthKitMetadata = z.infer<typeof metadataSchema>;

interface Connection {
  settings: IntegrationSettings<'workos'>;
  sdk: WorkOS;
  keys: ReturnType<typeof createRemoteJWKSet>;
}

/** Everything that the Hub asks WorkOS. The settings can change while the Hub runs. */
export class WorkOsConnection {
  private readonly integrations: Integrations;
  private readonly api: WorkOsApi | undefined;
  private readonly logger: Logger;
  private current: Connection | undefined;

  constructor(integrations: Integrations, logger: Logger, api?: WorkOsApi) {
    this.integrations = integrations;
    this.logger = logger;
    this.api = api;
  }

  /** The official SDK, set up with the current settings. */
  async sdk(): Promise<WorkOS> {
    return (await this.connect()).sdk;
  }

  /** Returns the AuthKit URL from the current WorkOS configuration. */
  async authkitUrl(): Promise<string> {
    return (await this.connect()).settings.authkitUrl;
  }

  /** Checks a token that AuthKit issued for exactly one MCP. Returns null if the token is not valid. */
  async verifyMcpToken(token: string, audience: string, requestId: string): Promise<AuthKitMcpIdentity | null> {
    const { settings, keys } = await this.connect();
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'],
        issuer: settings.authkitUrl,
        audience,
        clockTolerance: MCP_TOKEN_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'sub', 'client_id'],
      });
      // Tokens for AI agents come from the same issuer, but they do not belong to a person.
      if (payload.sub_profile === 'ai_agent') {
        return null;
      }
      const { sub: userId, client_id: clientId } = payload;
      if (typeof userId !== 'string' || !userId || typeof clientId !== 'string' || !clientId) {
        this.logger.info(
          { event: workosLogEvents.tokenIdentityClaimsInvalid.event, audience, requestId },
          workosLogEvents.tokenIdentityClaimsInvalid.message,
        );
        return null;
      }
      const issuedAt = typeof payload.iat === 'number' ? new Date(payload.iat * SECOND_MS).toJSON() : null;
      return { userId, clientId, issuedAt };
    } catch (error) {
      if (!isInvalidToken(error)) {
        throw this.unavailable(workosLogEvents.tokenCheckFailed, error);
      }
      this.logger.info(
        { event: workosLogEvents.tokenRefused.event, audience, requestId, error },
        workosLogEvents.tokenRefused.message,
      );
      return null;
    }
  }

  /** Reads and validates the authorization server metadata for the configured AuthKit URL. */
  async authorizationServerMetadata(): Promise<Record<string, unknown>> {
    return this.ask(workosLogEvents.metadataReadFailed, async ({ settings }) => readMetadata(settings.authkitUrl));
  }

  /** Finds the name and the redirect addresses of a client app, so the owner can check them (BE-09). */
  async findClientApp(clientId: string): Promise<WorkOsClientApp | null> {
    return this.ask(workosLogEvents.clientAppsReadFailed, async ({ sdk }) => {
      let after: string | undefined;
      for (let page = 0; page < MAX_CLIENT_PAGES; page++) {
        // The SDK has no option for `registration_types`, and leaves out these clients without it.
        const { data: body } = await sdk.get('/connect/applications', {
          query: {
            registration_types: 'dynamic',
            limit: WORKOS_CLIENT_PAGE_SIZE,
            order: 'desc',
            ...(after && { after }),
          },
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
  async findUser(userId: string): Promise<AuthKitProfile> {
    return this.ask(workosLogEvents.userReadFailed, async ({ sdk }) => {
      const user = await sdk.userManagement.getUser(userId);
      return { email: user.email, emailVerified: user.emailVerified, ...workOsUserProfile(user) };
    });
  }

  /** Resends an existing pending personal invitation or sends a new one without an organization. */
  async invite(email: string, requestId: string): Promise<void> {
    const { invitationStarted, invitationSent, invitationFailed } = workosLogEvents;
    this.logger.info({ event: invitationStarted.event, requestId }, invitationStarted.message);
    try {
      const { userManagement } = await this.sdk();
      const list = await userManagement.listInvitations({ email });
      const pending = (await list.autoPagination()).find(
        (invitation) =>
          invitation.state === 'pending' &&
          invitation.organizationId === null &&
          invitation.email.toLowerCase() === email,
      );
      if (pending) {
        await userManagement.resendInvitation(pending.id);
      } else {
        await userManagement.sendInvitation({ email });
      }
      this.logger.info({ event: invitationSent.event, requestId, resent: Boolean(pending) }, invitationSent.message);
    } catch (cause) {
      const error = safeProviderError(cause);
      this.logger.warn({ event: invitationFailed.event, requestId, error }, invitationFailed.message);
      if (cause instanceof HttpProblem) {
        throw cause;
      }
      const status = error?.status;
      if (status === undefined || status === 429 || status >= 500) {
        throw workosErrors.unavailable();
      }
      throw workosErrors.invitationRefused(status === 401 || status === 403 ? 502 : 422, error?.message || undefined);
    }
  }

  /** Revokes each authorized WorkOS application matching one of the client's registration IDs. */
  async disconnectApplications(userId: string, clientIds: ReadonlySet<string>, requestId: string): Promise<void> {
    const { userManagement } = await this.sdk();
    try {
      const list = await userManagement.listAuthorizedApplications(userId);
      for (const { application } of await list.autoPagination()) {
        if (clientIds.has(application.clientId)) {
          await userManagement.deleteAuthorizedApplication(userId, application.id).catch((cause: unknown) => {
            if (safeProviderError(cause)?.status !== 404) {
              throw cause;
            }
          });
        }
      }
    } catch (cause) {
      const event = workosLogEvents.disconnectApplicationsFailed;
      this.logger.warn({ event: event.event, requestId, error: safeProviderError(cause) }, event.message);
      throw workosErrors.unavailable();
    }
  }

  /** Tests new settings before they are saved (BE-11). */
  async test(settings: IntegrationSettings<'workos'>): Promise<void> {
    try {
      await readMetadata(settings.authkitUrl);
      await this.createSdk(settings).userManagement.listUsers({ limit: 1 });
    } catch (error) {
      this.logger.warn(
        { event: settingsLogEvents.workosTestFailed.event, integration: 'workos', error },
        settingsLogEvents.workosTestFailed.message,
      );
      throw integrationErrors.workosRejectedSettings(error);
    }
  }

  /** Runs a WorkOS operation and turns remote failures into the Hub's integration-unavailable error. */
  private async ask<T>(failure: LogEvent, run: (connection: Connection) => Promise<T>): Promise<T> {
    const connection = await this.connect();
    return run(connection).catch((error: unknown) => {
      throw this.unavailable(failure, error);
    });
  }

  /** Reuses the WorkOS connection until the saved settings change, and throws when WorkOS is not configured. */
  private async connect(): Promise<Connection> {
    const settings = await this.integrations.find('workos');
    if (!settings) {
      throw setupNeededErrors.workosNotSetUp();
    }
    if (this.current && JSON.stringify(this.current.settings) === JSON.stringify(settings)) {
      return this.current;
    }
    this.current = {
      settings,
      sdk: this.createSdk(settings),
      keys: createRemoteJWKSet(new URL('/oauth2/jwks', settings.authkitUrl), { timeoutDuration: WORKOS_TIMEOUT_MS }),
    };
    return this.current;
  }

  /** Creates a WorkOS SDK client with the Hub timeout and any supplied endpoint override. */
  private createSdk({ apiKey, clientId }: IntegrationSettings<'workos'>): WorkOS {
    return new WorkOS({ apiKey, clientId, timeout: WORKOS_TIMEOUT_MS, ...this.api });
  }

  /** Logs the underlying WorkOS failure and returns the public integration-unavailable error. */
  private unavailable(logEvent: LogEvent, error: unknown): HttpProblem {
    this.logger.error({ event: logEvent.event, error }, logEvent.message);
    return workosErrors.unavailable();
  }
}

/** Maps the WorkOS SDK profile to the fields stored in the users list. */
export function workOsUserProfile({ firstName, lastName, profilePictureUrl }: User): UserProfile {
  const name = [firstName, lastName].filter(Boolean).join(' ');
  return { name: name || null, pictureUrl: profilePictureUrl ?? null };
}

/** Fetches and validates AuthKit metadata, requiring its issuer to match the configured URL. */
async function readMetadata(authkitUrl: string): Promise<AuthKitMetadata> {
  const response = await fetch(new URL('/.well-known/oauth-authorization-server', authkitUrl), {
    signal: AbortSignal.timeout(WORKOS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw workosErrors.authKitRejectedRequest(response.status);
  }
  const metadata = metadataSchema.parse(await response.json());
  // Tokens name this address as their issuer, so a different one would refuse every token later.
  if (metadata.issuer !== authkitUrl) {
    throw workosErrors.authKitIssuerMismatch(metadata.issuer);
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
