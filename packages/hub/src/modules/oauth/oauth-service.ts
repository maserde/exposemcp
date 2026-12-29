import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { LoginIdentity, LoginProvider } from '@exposemcp/hub/integrations/login-provider.ts';
import { mcpResourceUrl } from '@exposemcp/hub/modules/external-resources/mcp-address.ts';
import type { McpRepository } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import type { Encryption } from '@exposemcp/hub/settings/encryption.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import { setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { SettingsRepository } from '@exposemcp/hub/settings/settings-repository.ts';
import { type LogEvent, SECOND_MS } from '@exposemcp/shared';
import { exportJWK, generateKeyPair, importJWK, errors as joseErrors, jwtVerify } from 'jose';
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
} from './oauth-constants.ts';
import { oauthErrors } from './oauth-errors.ts';
import { createProvider } from './oauth-provider.ts';
import type { OAuthRepository } from './oauth-repository.ts';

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

interface OAuthOptions {
  records: OAuthRepository;
  login: LoginProvider;
  mcps: McpRepository;
  settings: SettingsRepository;
  hubSettings: HubSettingsStore;
  encryption: Encryption;
  logger: Logger;
}

interface VerifiedToken {
  userId: string;
  clientId: string;
  issuedAt: string;
}

interface ClientApp {
  name: string;
  redirectUris: string[];
}

export interface OAuthRequestContext {
  requestId: string;
  clientId?: string;
  mcp?: string;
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
  private readonly checks = new Map<string, Promise<boolean>>();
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
    const { clientId, requestId, mcp } = context;
    this.options.logger[level](
      {
        event: entry.event,
        requestId,
        clientId: clientId ? (URL.parse(clientId)?.hostname ?? clientId) : null,
        mcp: mcp ?? null,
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

  /** Resolves only an exact canonical address belonging to an exposed MCP. */
  async exposedMcpName(address: unknown): Promise<string> {
    if (typeof address !== 'string' || !URL.canParse(address)) {
      throw oauthErrors.unknownResource();
    }

    const hostname = new URL(address).hostname;
    if (mcpResourceUrl(hostname) !== address) {
      throw oauthErrors.unknownResource();
    }

    const mcp = await this.options.mcps.findByHostname(hostname);
    if (!mcp?.exposed || mcp.hostname !== hostname) {
      throw oauthErrors.unknownResource();
    }
    return mcp.name;
  }

  /** Verifies only Hub-issued access JWTs against a local public key. */
  async verifyAccessToken(token: string, audience: string): Promise<VerifiedToken | null> {
    const { provider, verificationKey } = await this.current();
    try {
      const { payload } = await jwtVerify(token, verificationKey, {
        algorithms: [SIGNING_ALGORITHM],
        typ: 'at+jwt',
        issuer: provider.issuer,
        audience,
        requiredClaims: ['iat', 'exp', 'sub', 'client_id'],
      });

      const { sub, client_id: clientId, iat, scope } = payload;
      if (payload.aud !== audience || !sub || typeof clientId !== 'string' || !clientId) {
        return null;
      }
      if (typeof iat !== 'number' || typeof scope !== 'string' || !scope.split(' ').includes(MCP_SCOPE)) {
        return null;
      }
      return { userId: sub, clientId, issuedAt: new Date(iat * SECOND_MS).toISOString() };
    } catch (error) {
      if (error instanceof joseErrors.JOSEError) {
        return null;
      }
      throw error;
    }
  }

  /** Resolves a registered client or validated metadata document. */
  async findClientApp(clientId: string): Promise<ClientApp | null> {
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

  /** Returns the newest live login without the provider token. */
  findLogin(userId: string, clientId: string): Promise<LoginIdentity | null> {
    return this.options.records.findLogin(userId, clientId);
  }

  /** Ends the user's grants only for the selected apps. */
  endLogins(userId: string, clientIds: Iterable<string>): Promise<void> {
    return this.options.records.endLogins(userId, [...clientIds]);
  }

  /** Shares one in-flight rotation per grant, including failures. */
  async renew(grantId: string, userId: string, context: OAuthRequestContext): Promise<boolean> {
    const running = this.checks.get(grantId);
    if (running) {
      return running;
    }

    const check = this.checkProviderLogin(grantId, userId, context);
    this.checks.set(grantId, check);
    try {
      return await check;
    } finally {
      this.checks.delete(grantId);
    }
  }

  /** Persists rotation before issuance and distinguishes refusals from outages. */
  private async checkProviderLogin(grantId: string, userId: string, context: OAuthRequestContext): Promise<boolean> {
    const { records, login, encryption } = this.options;
    const row = await records.login(grantId);
    if (row?.refresh_token && row.user_id === userId && row.client_id === context.clientId) {
      if (row.checked_at && Date.now() - Date.parse(row.checked_at) < LOGIN_CHECK_CACHE_MS) {
        return true;
      }

      const token = await encryption.decrypt(row.refresh_token);
      const result = await login.checkLogin(token, context.requestId).catch((error: unknown) => {
        this.log('warn', oauthLogEvents.providerUnavailable, context, error);
        throw oauthErrors.providerUnavailable();
      });
      if (result.status === 'active' && result.refreshToken) {
        return records.checked(grantId, result.refreshToken);
      }
    }

    await records.revoke(grantId);
    this.log('warn', oauthLogEvents.renewalRefused, context);
    return false;
  }
}
