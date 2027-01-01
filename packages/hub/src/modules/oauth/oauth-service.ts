import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Database } from '@exposemcp/hub/db/database.ts';
import { mcpResourceUrl } from '@exposemcp/hub/http/mcp-address.ts';
import type { LoginIdentity, LoginProvider } from '@exposemcp/hub/integrations/login-provider.ts';
import { coversUserEntry, LoginChecks } from '@exposemcp/hub/modules/login/login-checks.ts';
import { type EndpointTarget, type McpRepository, targetFields } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { type LogEvent, SECOND_MS } from '@exposemcp/shared';
import { exportJWK, generateKeyPair, importJWK, errors as joseErrors, jwtVerify } from 'jose';
import type { Transaction } from 'kysely';
import { errors, type Provider } from 'oidc-provider';
import type { Logger } from 'pino';
import { z } from 'zod';
import {
  COOKIE_SECRET_BYTES,
  LOGIN_CHECK_CACHE_MS,
  MCP_SCOPE,
  OAUTH_KEYS_SETTING,
  oauthLogEvents,
  SIGNING_ALGORITHM,
  type TokenRefusalCode,
} from './oauth-constants.ts';
import { oauthErrors } from './oauth-errors.ts';
import { createProvider } from './oauth-provider.ts';
import type { GrantIdentity, OAuthRepository } from './oauth-repository.ts';

const sealedKeysSchema = z.object({ ciphertext: z.string() });

const keysSchema = z.object({
  cookie: z.string().min(1),
  jwk: z.looseObject({
    kty: z.literal('RSA'),
    alg: z.literal('RS256'),
    use: z.literal('sig'),
    kid: z.string(),
    n: z.string(),
    e: z.string(),
    d: z.string(),
  }),
});

export type OAuthKeys = z.infer<typeof keysSchema>;

interface OAuthRuntime {
  sealed: string;
  provider: Provider;
  verificationKey: CryptoKey;
}

interface OwnerRegistration extends ClientApp {
  userId: string;
  userEmail: string;
  clientId: string;
  requestedMcpId: string | null;
}

interface OAuthAdmission {
  entryCreatedAt(userId: string, verifiedEmail: string | null): Promise<string | null>;
  admitOwner(
    input: OwnerRegistration,
    mcp: EndpointTarget,
    requestId: string,
  ): Promise<'admitted' | 'blocked' | 'noTools'>;
  /** Read-only: the tools that the client of the owner gets with "Allow", or 'blocked'. */
  ownerConsentTools(
    input: Pick<OwnerRegistration, 'userId' | 'clientId' | 'redirectUris'>,
    mcp: EndpointTarget,
  ): Promise<string[] | 'blocked'>;
  /** Read-only: the tools of this MCP that the listed person has, or 'blocked'. */
  listedConsentTools(
    input: Pick<OwnerRegistration, 'userId' | 'clientId' | 'redirectUris'>,
    verifiedEmail: string | null,
    mcp: EndpointTarget,
  ): Promise<string[] | 'blocked'>;
}

interface OAuthOptions {
  admission: OAuthAdmission;
  records: OAuthRepository;
  login: LoginProvider;
  mcps: McpRepository;
  settings: SettingsRepository;
  hubSettings: HubSettingsStore;
  encryption: Encryption;
  logger: Logger;
}

export interface VerifiedToken {
  userId: string;
  clientId: string;
  issuedAt: string;
  grantHash: string;
}

export interface ClientApp {
  name: string;
  redirectUris: string[];
}

export interface McpGrant extends GrantIdentity {
  app: ClientApp;
}

type RenewalOutcome = 'active' | 'cached' | 'refused' | 'identity_unavailable';

type EntryProfile = LoginIdentity | 'refused' | 'unavailable' | null;

/** Missing evidence is never equivalent to a successful token check. */
function hasCurrentIdentity(grant: GrantIdentity, createdAt: string): boolean {
  return grant.confirmedAt !== null && coversUserEntry(Date.parse(grant.confirmedAt), createdAt);
}

/** Returns a reusable check time, excluding absent, invalid and future timestamps. */
function recentCheckTime(checkedAt: string | null): number | null {
  if (checkedAt === null) {
    return null;
  }

  const timestamp = Date.parse(checkedAt);
  const age = Date.now() - timestamp;

  return age >= 0 && age < LOGIN_CHECK_CACHE_MS ? timestamp : null;
}

const clientMetadataSchema = z.object({
  client_id: z.string().min(1),
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string().min(1)).nonempty(),
});

const consentClientSchema = z.object({
  clientId: z.string().min(1),
  name: z.string(),
  redirectUris: z.array(z.string().min(1)).nonempty(),
});

export interface OAuthRequestContext {
  requestId: string;
  clientId?: string;
  mcp?: string | null;
  mcpToolGroupId?: string;
  mcpToolGroup?: string;
}

interface ErrorDetails {
  name: string;
  code: string | number | null;
  message?: string;
}

/** Records diagnostic fields without serializing stack traces, request objects or causes. */
function errorDetails(cause: unknown): ErrorDetails {
  if (!(cause instanceof Error)) {
    return { name: typeof cause, code: null };
  }

  const code = 'code' in cause ? cause.code : undefined;
  const diagnosticCode = typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(code);
  const details: ErrorDetails = {
    name: cause.constructor.name,
    code: diagnosticCode || typeof code === 'number' ? code : null,
  };

  if (cause instanceof errors.OIDCProviderError) {
    details.code = cause.error;
    return details;
  }

  // Vendor, validation and SQL messages can echo credentials, callback codes, cookies or email addresses.
  // Only include local diagnostics with no interpolated request data or opaque credential-like fragments.
  const sensitive = /@|token|cookie|code\b|bearer|password|secret|authorization|[A-Za-z0-9_-]{24,}|[?=&]|[\r\n]/i;
  if (!(cause instanceof z.ZodError) && !sensitive.test(cause.message)) {
    details.message = cause.message;
  }

  return details;
}

/** Manages one issuer and its grant-bound provider checks. */
export class OAuthService {
  readonly options: OAuthOptions;
  private runtime?: OAuthRuntime;
  private readonly checks = new LoginChecks<RenewalOutcome>();
  private readonly requests = new WeakMap<IncomingMessage, OAuthRequestContext>();

  /** Shares a repository and login provider across issuer changes. */
  constructor(options: OAuthOptions) {
    this.options = options;
  }

  /** Attaches trusted log fields without copying arbitrary request headers. */
  track(request: IncomingMessage, requestId: string): void {
    this.requests.set(request, { requestId });
  }

  /** Retrieves the request context for a library callback. */
  requestContext(request: IncomingMessage): OAuthRequestContext {
    return this.requests.get(request) ?? { requestId: randomUUID() };
  }

  /** Logs the selected event without exposing metadata query strings or raw exceptions. */
  log(level: 'info' | 'warn' | 'error', entry: LogEvent, context: OAuthRequestContext, cause?: unknown): void {
    const { clientId, requestId, mcp, mcpToolGroupId, mcpToolGroup } = context;

    this.options.logger[level](
      {
        event: entry.event,
        requestId,
        clientId: clientId ? (URL.parse(clientId)?.hostname ?? clientId) : null,
        mcp: mcp ?? null,
        mcpToolGroupId,
        mcpToolGroup,
        error: cause === undefined ? undefined : errorDetails(cause),
      },
      entry.message,
    );
  }

  /** Creates secrets only for configured Hubs and always reloads the winning insert. */
  private async loadSealedKeys(): Promise<string> {
    const { settings, encryption, records } = this.options;
    let value = await settings.find(OAUTH_KEYS_SETTING);

    if (value === null) {
      const pair = await generateKeyPair(SIGNING_ALGORITHM, { extractable: true });
      const jwk = { ...(await exportJWK(pair.privateKey)), use: 'sig', alg: SIGNING_ALGORITHM, kid: randomUUID() };
      const cookie = randomBytes(COOKIE_SECRET_BYTES).toString('base64url');

      await records.initializeKeys(await encryption.encrypt(JSON.stringify({ jwk, cookie })));
      value = await settings.find(OAUTH_KEYS_SETTING);
    }

    return sealedKeysSchema.parse(value).ciphertext;
  }

  /** Rebuilds the provider whenever its issuer or encrypted key material changes. */
  async current(): Promise<OAuthRuntime> {
    const settings = await this.options.hubSettings.find();
    if (!settings) {
      throw setupNeededErrors.hubNotSetUp();
    }

    const ciphertext = await this.loadSealedKeys();
    const issuer = settings.publicUrl;
    if (this.runtime?.sealed === ciphertext && this.runtime.provider.issuer === issuer) {
      return this.runtime;
    }

    const keys = keysSchema.parse(JSON.parse(await this.options.encryption.decrypt(ciphertext)));
    const { kty, n, e } = keys.jwk;
    const verificationKey = await importJWK({ kty, n, e }, SIGNING_ALGORITHM);
    if (verificationKey instanceof Uint8Array) {
      throw oauthErrors.invalidPublicKey();
    }

    this.runtime = { sealed: ciphertext, provider: createProvider(this, issuer, keys), verificationKey };

    return this.runtime;
  }

  /** Requires an exact public address and binds its current identity to this request. */
  async exposedTarget(address: unknown, context: OAuthRequestContext): Promise<EndpointTarget> {
    if (typeof address !== 'string' || !URL.canParse(address)) {
      throw oauthErrors.unknownResource();
    }

    const hostname = new URL(address).hostname;
    if (mcpResourceUrl(hostname) !== address) {
      throw oauthErrors.unknownResource();
    }

    const target = await this.options.mcps.findTarget(hostname);
    if (!target) {
      throw oauthErrors.unknownResource();
    }

    Object.assign(context, targetFields(target));

    return target;
  }

  /** Verifies only Hub-issued access JWTs against a local public key. */
  async verifyAccessToken(
    token: string,
    audience: string,
    context: OAuthRequestContext,
  ): Promise<VerifiedToken | null> {
    const { provider, verificationKey } = await this.current();

    try {
      const { payload } = await jwtVerify(token, verificationKey, {
        algorithms: [SIGNING_ALGORITHM],
        typ: 'at+jwt',
        issuer: provider.issuer,
        audience,
        requiredClaims: ['iat', 'exp', 'sub', 'client_id', 'grant_hash'],
      });

      const { sub, client_id: clientId, iat, scope, grant_hash: grantHash } = payload;
      if (payload.aud !== audience) {
        return this.refuseToken(context, 'wrong_audience');
      }
      if (typeof sub !== 'string' || !sub || typeof clientId !== 'string' || !clientId) {
        return this.refuseToken(context, 'invalid_token');
      }
      if (typeof iat !== 'number' || typeof scope !== 'string' || !scope.split(' ').includes(MCP_SCOPE)) {
        return this.refuseToken(context, 'invalid_token');
      }
      if (typeof grantHash !== 'string' || !grantHash) {
        return this.refuseToken(context, 'invalid_token');
      }

      return { userId: sub, clientId, issuedAt: new Date(iat * SECOND_MS).toISOString(), grantHash };
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired) {
        return this.refuseToken(context, 'expired');
      }
      if (error instanceof joseErrors.JWTClaimValidationFailed && error.claim === 'aud') {
        return this.refuseToken(context, 'wrong_audience');
      }
      if (error instanceof joseErrors.JWSSignatureVerificationFailed) {
        return this.refuseToken(context, 'bad_signature');
      }
      if (error instanceof joseErrors.JOSEError) {
        return this.refuseToken(context, 'invalid_token');
      }

      throw error;
    }
  }

  /** Logs only fixed codes because JOSE errors may contain token claims or the raw bearer value. */
  private refuseToken(context: OAuthRequestContext, code: TokenRefusalCode): null {
    const { requestId, mcp, mcpToolGroupId, mcpToolGroup } = context;
    const { event, message } = oauthLogEvents.tokenRefused;

    this.options.logger.info({ event, requestId, mcp, mcpToolGroupId, mcpToolGroup, code }, message);

    return null;
  }

  /** Resolves consent metadata, including remote client documents when required. */
  async resolveConsentClient(clientId: string): Promise<ClientApp | null> {
    const { provider } = await this.current();
    try {
      const client = await provider.Client.find(clientId);

      return client ? { name: client.clientName ?? clientId, redirectUris: [...(client.redirectUris ?? [])] } : null;
    } catch (error) {
      const invalidRedirect = error instanceof errors.OIDCProviderError && error.error === 'invalid_redirect_uri';
      if (error instanceof errors.InvalidClient || error instanceof errors.InvalidClientMetadata || invalidRedirect) {
        return null;
      }

      throw error;
    }
  }

  /** Requires the signed grant reference and resolves the profile and client without a network lookup. */
  async findSavedGrant(
    { userId, clientId, grantHash }: VerifiedToken,
    context: OAuthRequestContext,
  ): Promise<McpGrant | null> {
    const saved = await this.options.records.findSavedGrant(userId, clientId, grantHash);
    if (!saved) {
      return this.refuseToken(context, 'no_live_grant');
    }

    const app = saved.clientPayload === null ? null : this.parseSavedClient(clientId, saved.clientPayload);
    if (!app) {
      return this.refuseToken(context, 'no_client');
    }

    const { profile, grantId, checkedAt, confirmedAt } = saved;

    return { app, profile, grantId, checkedAt, confirmedAt };
  }

  /** Validates the stored registration or consent snapshot against the signed client ID. */
  private parseSavedClient(clientId: string, payload: string): ClientApp | null {
    const data: unknown = JSON.parse(payload);
    if (URL.canParse(clientId)) {
      const snapshot = z.object({ extra: consentClientSchema }).safeParse(data);
      if (!snapshot.success || snapshot.data.extra.clientId !== clientId) {
        return null;
      }

      const { name, redirectUris } = snapshot.data.extra;
      return { name, redirectUris };
    }

    const registration = clientMetadataSchema.safeParse(data);
    if (!registration.success || registration.data.client_id !== clientId) {
      return null;
    }

    return { name: registration.data.client_name ?? clientId, redirectUris: registration.data.redirect_uris };
  }

  /** Ends the user's grants only for the selected apps. */
  endLogins(userId: string, clientIds: Iterable<string>, transaction: Transaction<Database>): Promise<void> {
    return this.options.records.endLogins(userId, [...clientIds], transaction);
  }

  /** Rechecks only the grant named by this token when the candidate is newer than its identity. */
  async profileForEntry(
    grant: McpGrant,
    token: VerifiedToken,
    createdAt: string,
    requestId: string,
  ): Promise<EntryProfile> {
    if (hasCurrentIdentity(grant, createdAt)) {
      return grant.profile;
    }

    const { grantId, checkedAt } = grant;
    if (grant.confirmedAt === null && coversUserEntry(recentCheckTime(checkedAt), createdAt)) {
      return null;
    }

    const context = { requestId, clientId: token.clientId };
    const check = (): Promise<RenewalOutcome> => this.checkProviderLogin(grantId, token.userId, context, checkedAt);

    try {
      let result = await this.checks.run(grantId, check);
      if (result === 'cached') {
        // A concurrent token request used its validity cache without checking the email.
        result = await this.checks.run(grantId, check);
      }

      if (result === 'refused') {
        return 'refused';
      }

      if (result === 'identity_unavailable') {
        return 'unavailable';
      }
    } catch (error) {
      if (error instanceof errors.TemporarilyUnavailable) {
        return 'unavailable';
      }

      throw error;
    }

    const current = await this.findSavedGrant(token, context);
    if (!current || current.grantId !== grantId) {
      return 'refused';
    }

    return hasCurrentIdentity(current, createdAt) ? current.profile : null;
  }

  /** Shares one in-flight rotation per grant, including failures. */
  async renew(grantId: string, userId: string, context: OAuthRequestContext): Promise<boolean> {
    const result = await this.checks.run(grantId, () => this.checkProviderLogin(grantId, userId, context));

    return result !== 'refused';
  }

  /** Persists rotation before issuance and distinguishes refusals from outages. */
  private async checkProviderLogin(
    grantId: string,
    userId: string,
    context: OAuthRequestContext,
    observedCheck?: string | null,
  ): Promise<RenewalOutcome> {
    const { records, login, encryption } = this.options;
    const row = await records.login(grantId);
    if (row?.refresh_token && row.user_id === userId && row.client_id === context.clientId) {
      if (observedCheck !== undefined && row.checked_at !== observedCheck) {
        return 'active';
      }

      if (observedCheck === undefined && recentCheckTime(row.checked_at) !== null) {
        return 'cached';
      }

      const token = await encryption.decrypt(row.refresh_token);
      const confirmedAt = new Date().toISOString();
      const result = await login.checkLogin(token, context.requestId, userId).catch((error: unknown) => {
        this.log('warn', oauthLogEvents.providerUnavailable, context, error);
        throw oauthErrors.providerUnavailable();
      });

      if (
        result.status === 'active' &&
        result.refreshToken &&
        (!result.identity || result.identity.userId === userId)
      ) {
        const saved = await records.checked(grantId, result, confirmedAt);
        if (!saved) {
          return 'refused';
        }

        return result.identityFailure ? 'identity_unavailable' : 'active';
      }
    }

    await records.revoke(grantId);
    this.log('warn', oauthLogEvents.renewalRefused, context);

    return 'refused';
  }
}
