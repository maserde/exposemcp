import { hash, timingSafeEqual } from 'node:crypto';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { coversUserEntry } from '@exposemcp/hub/modules/login/login-checks.ts';
import { CALLBACK_PATH } from '@exposemcp/hub/modules/login/login-constants.ts';
import { type LoginCallbackQuery, loginCallbackParameters } from '@exposemcp/hub/modules/login/login-routes.ts';
import type { EndpointTarget } from '@exposemcp/hub/modules/mcps/mcp-repository.ts';
import { SECOND_MS } from '@exposemcp/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { errors, type InteractionResults, type Provider } from 'oidc-provider';
import { z } from 'zod';
import {
  ATTEMPT_COOKIE_OPTIONS,
  ATTEMPT_COOKIE_PREFIX,
  CLIENT_SNAPSHOT_MODEL,
  GRANT_LIFETIME_SECONDS,
  LOGIN_ATTEMPT_LIFETIME_SECONDS,
  LOGIN_PATH,
  MCP_SCOPE,
  oauthLogEvents,
  PENDING_LOGIN_MODEL,
} from './oauth-constants.ts';
import {
  ACCESS_DENIED,
  connectionRefusals,
  consentEmptyTools,
  GROUP_NO_TOOLS,
  GROUP_NO_VISIBLE_TOOLS,
  INVALID_LOGIN,
} from './oauth-errors.ts';
import { type ConsentTools, consentPage, errorPage } from './oauth-pages.ts';
import { digest } from './oauth-repository.ts';
import type { ClientApp, OAuthRequestContext, OAuthService } from './oauth-service.ts';

const attemptSchema = z.object({
  uid: z.string(),
  state: z.string().min(1),
  verifier: z.string(),
  issuer: z.string(),
  expires: z.number(),
});

const authorizationSchema = z.object({
  client_id: z.string(),
  redirect_uri: z.string(),
  resource: z.string(),
  scope: z.string(),
});

const pendingLoginSchema = z.object({
  confirmedAt: z.iso.datetime().nullable().default(null),
  identity: z.object({
    userId: z.string().min(1),
    email: z.string(),
    emailVerified: z.boolean(),
    name: z.string().nullable(),
    pictureUrl: z.string().nullable(),
    authenticatedAtMs: z.number().nullable(),
  }),
  refreshToken: z.string(),
});

const decisionSchema = z.enum(['allow', 'cancel']);

type LoginAttempt = z.infer<typeof attemptSchema>;

type PendingLogin = z.infer<typeof pendingLoginSchema>;

type ConnectionRefusal = keyof typeof connectionRefusals;

type ConnectionIdentity = 'owner' | 'listed' | 'ownerLogin' | 'notListed';

type ConnectedPerson = Extract<ConnectionIdentity, 'owner' | 'listed'>;

interface BrowserInteraction {
  mcp: EndpointTarget;
  service: OAuthService;
  provider: Provider;
  request: FastifyRequest;
  reply: FastifyReply;
  uid: string;
  params: z.infer<typeof authorizationSchema>;
  context: OAuthRequestContext;
}

type InteractionHandler = (interaction: BrowserInteraction) => Promise<FastifyReply>;

/** Keeps separate login attempts in one browser without putting raw state in cookie names. */
function attemptCookieName(state: string): string {
  return ATTEMPT_COOKIE_PREFIX + hash('sha256', state, 'base64url');
}

/** Returns a short browser error without exposing provider messages. */
function rejectLogin(reply: FastifyReply, status: number = 400): FastifyReply {
  const failure = errorPage(INVALID_LOGIN);

  return reply.code(status).headers(failure.headers).send(failure.html);
}

/** Recognizes only an encrypted attempt issued to this browser for the exact callback state. */
async function readAttempt(
  service: OAuthService,
  request: FastifyRequest,
  state: string,
): Promise<LoginAttempt | null> {
  const cookie = request.cookies[attemptCookieName(state)];
  if (!cookie) {
    return null;
  }

  try {
    const attempt = attemptSchema.parse(JSON.parse(await service.options.encryption.decrypt(cookie)));
    const saved = Buffer.from(attempt.state);
    const received = Buffer.from(state);

    return saved.length === received.length && timingSafeEqual(saved, received) ? attempt : null;
  } catch {
    // A malformed cookie cannot identify a client callback; console state validation still runs.
    return null;
  }
}

/** Completes only the matched attempt and leaves console callbacks and other tabs alone. */
export async function finishOAuth(
  service: OAuthService,
  request: FastifyRequest,
  reply: FastifyReply,
  callback: LoginCallbackQuery,
): Promise<boolean> {
  if (!callback.code && callback.error === undefined) {
    return false;
  }

  const attempt = await readAttempt(service, request, callback.state);
  if (!attempt) {
    return false;
  }

  reply.clearCookie(attemptCookieName(callback.state), ATTEMPT_COOKIE_OPTIONS);
  const { provider } = await service.current();
  if (attempt.expires <= Date.now() || provider.issuer !== attempt.issuer) {
    rejectLogin(reply);
    return true;
  }

  const context: OAuthRequestContext = { requestId: request.id };
  try {
    const interaction = await provider.Interaction.find(attempt.uid);
    if (!interaction || interaction.result) {
      rejectLogin(reply);
      return true;
    }

    const params = authorizationSchema.parse(interaction.params);
    context.clientId = params.client_id;

    if (callback.error !== undefined || !callback.code) {
      // The interaction cookie is scoped to /oauth/login/:uid, not /auth/callback.
      // Only deny here; the provider checks the matching resume cookie before redirecting to the app.
      interaction.result = { error: ACCESS_DENIED };
      await interaction.persist();

      service.log('info', oauthLogEvents.cancel, context);

      reply.redirect(interaction.returnTo);
    } else {
      await service.exposedTarget(params.resource, context);
      await savePendingLogin(service, attempt, callback.code, request, interaction.exp);

      reply.redirect(`${LOGIN_PATH}/${encodeURIComponent(attempt.uid)}/consent`);
    }
  } catch (error) {
    const status = error instanceof HttpProblem && error.status === 503 ? 503 : 502;
    handleBrowserError(service, context, reply, error, status);
  }

  return true;
}

/** Retains provider credentials only in encrypted storage until consent or interaction expiry. */
async function savePendingLogin(
  service: OAuthService,
  attempt: LoginAttempt,
  code: string,
  request: FastifyRequest,
  expiresAtSeconds: number,
): Promise<void> {
  const { login, records } = service.options;
  const callbackUrl = new URL(attempt.issuer + CALLBACK_PATH);
  callbackUrl.search = loginCallbackParameters(request).toString();

  // Consent can be delayed. Only the provider exchange can establish freshness.
  const confirmedAt = new Date().toISOString();
  const { identity, refreshToken } = await login.finishLogin({
    code,
    codeVerifier: attempt.verifier,
    requestId: request.id,
    callbackUrl,
    expectedState: attempt.state,
    loginStartedAtMs: null,
  });

  const lifetime = Math.min(LOGIN_ATTEMPT_LIFETIME_SECONDS, expiresAtSeconds - Date.now() / SECOND_MS);
  const extra = { identity, refreshToken, confirmedAt };
  await records.adapter(PENDING_LOGIN_MODEL).upsert(attempt.uid, { extra }, lifetime);
}

/** Translates expected browser failures and logs unexpected errors once. */
function handleBrowserError(
  service: OAuthService,
  context: OAuthRequestContext,
  reply: FastifyReply,
  error: unknown,
  status: number,
): FastifyReply {
  if (error instanceof errors.OIDCProviderError || error instanceof z.ZodError) {
    return rejectLogin(reply);
  }

  service.log('error', oauthLogEvents.unexpectedError, context, error);
  return rejectLogin(reply, status);
}

/** Checks the path-bound library cookie, interaction state and resource before every browser action. */
async function withInteraction(
  service: OAuthService,
  request: FastifyRequest,
  reply: FastifyReply,
  uid: string,
  handle: InteractionHandler,
): Promise<FastifyReply> {
  const { provider } = await service.current();
  const requestContext = service.requestContext(request.raw);

  try {
    const interaction = await provider.interactionDetails(request.raw, reply.raw);
    if (interaction.uid !== uid || interaction.result) {
      return rejectLogin(reply);
    }

    const params = authorizationSchema.parse(interaction.params);
    requestContext.clientId = params.client_id;
    const mcp = await service.exposedTarget(params.resource, requestContext);

    return await handle({
      service,
      provider,
      request,
      reply,
      uid,
      params,
      mcp,
      context: requestContext,
    });
  } catch (error) {
    return handleBrowserError(service, requestContext, reply, error, 500);
  }
}

/** Starts a separate provider login for this tab and seals the associated PKCE verifier. */
async function startLogin({ service, provider, uid, reply, context }: BrowserInteraction): Promise<FastifyReply> {
  const { login, encryption } = service.options;
  const { url, state, codeVerifier } = await login.startLogin({
    redirectUri: provider.issuer + CALLBACK_PATH,
    freshLogin: false,
  });

  const attempt: LoginAttempt = {
    uid,
    state,
    verifier: codeVerifier,
    issuer: provider.issuer,
    expires: Date.now() + LOGIN_ATTEMPT_LIFETIME_SECONDS * SECOND_MS,
  };

  const value = await encryption.encrypt(JSON.stringify(attempt));
  service.log('info', oauthLogEvents.loginStarted, context);

  return reply
    .setCookie(attemptCookieName(state), value, {
      ...ATTEMPT_COOKIE_OPTIONS,
      maxAge: LOGIN_ATTEMPT_LIFETIME_SECONDS,
    })
    .redirect(url);
}

/** Retrieves only the unclaimed provider result for the current interaction. */
async function pendingLogin({ service, uid }: BrowserInteraction): Promise<PendingLogin | null> {
  const saved = await service.options.records.adapter(PENDING_LOGIN_MODEL).find(uid);

  return saved ? pendingLoginSchema.parse(saved.extra) : null;
}

/** Returns the lowercase email only when the login provider verified it. */
function verifiedEmail({ email, emailVerified }: PendingLogin['identity']): string | null {
  return emailVerified ? email.toLowerCase() : null;
}

/** Checks the current owner and list against the time of the provider exchange. */
async function connectionIdentity(
  service: OAuthService,
  { identity, confirmedAt }: PendingLogin,
): Promise<ConnectionIdentity> {
  const { admission, hubSettings } = service.options;
  const settings = await hubSettings.find();
  if (identity.userId === settings?.ownerUserId) {
    return 'owner';
  }

  const email = identity.email.toLowerCase();
  if (settings?.ownerUserId === null && settings.ownerEmail.toLowerCase() === email) {
    return 'ownerLogin';
  }

  const createdAt = await admission.entryCreatedAt(identity.userId, verifiedEmail(identity));
  if (!createdAt || !confirmedAt || !coversUserEntry(Date.parse(confirmedAt), createdAt)) {
    return 'notListed';
  }

  return 'listed';
}

/** Ends the browser interaction locally without sending a code to the app. */
async function refuseConnection(
  interaction: BrowserInteraction,
  email: string,
  reason: ConnectionRefusal,
): Promise<FastifyReply> {
  const { service, reply, context, uid } = interaction;
  await service.options.records.adapter(PENDING_LOGIN_MODEL).destroy(uid);
  await resumeInteraction(interaction, { error: ACCESS_DENIED });

  if (reason !== 'noTools') {
    service.log('warn', oauthLogEvents.connectionRefused, context);
  }

  const emptyGroup = reason === 'noTools' && 'label' in interaction.mcp;
  const failure = errorPage(emptyGroup ? GROUP_NO_TOOLS : connectionRefusals[reason], email);

  return reply.code(403).headers(failure.headers).send(failure.html);
}

/** Reads the tools that "Allow" gives this client. It saves nothing, and "Allow" still decides alone. */
async function consentTools(
  { service, params, mcp }: BrowserInteraction,
  { identity }: PendingLogin,
  person: ConnectedPerson,
  client: ClientApp,
): Promise<ConsentTools> {
  const { admission } = service.options;

  const registration = { userId: identity.userId, clientId: params.client_id, redirectUris: client.redirectUris };
  const tools =
    person === 'listed'
      ? await admission.listedConsentTools(registration, verifiedEmail(identity), mcp)
      : await admission.ownerConsentTools(registration, mcp);
  if (tools === 'blocked') {
    return { names: [], emptyMessage: consentEmptyTools.blocked };
  }

  const ownerMessage = 'label' in mcp ? GROUP_NO_VISIBLE_TOOLS : consentEmptyTools.owner;
  const emptyMessage = person === 'listed' ? consentEmptyTools.listed : ownerMessage;

  return { names: tools, emptyMessage, followsGroup: 'label' in mcp && person === 'owner' };
}

/** Displays the exact redirect, the resource and the tools selected by this client. */
async function showConsent(interaction: BrowserInteraction): Promise<FastifyReply> {
  const { service, reply, params, mcp } = interaction;
  const pending = await pendingLogin(interaction);
  if (!pending) {
    return rejectLogin(reply);
  }

  const identity = await connectionIdentity(service, pending);
  if (identity === 'notListed' || identity === 'ownerLogin') {
    if (!(await service.options.records.claim(PENDING_LOGIN_MODEL, interaction.uid))) {
      return rejectLogin(reply);
    }

    return refuseConnection(interaction, pending.identity.email, identity);
  }

  const client = await service.resolveConsentClient(params.client_id);
  if (!client) {
    return rejectLogin(reply);
  }

  const tools = await consentTools(interaction, pending, identity, client);
  const consent = consentPage({
    email: pending.identity.email,
    clientName: client.name,
    clientId: params.client_id,
    redirect: params.redirect_uri,
    mcp: 'label' in mcp ? (mcp.label ?? mcp.name) : mcp.name,
    isGroup: 'label' in mcp,
    resource: params.resource,
    tools,
  });

  return reply.headers(consent.headers).send(consent.html);
}

/** Captures URL-based registrations so token requests never fetch metadata again. */
async function saveClientSnapshot(
  service: OAuthService,
  clientId: string,
  grantId: string,
  client: ClientApp,
): Promise<void> {
  if (!URL.canParse(clientId)) {
    return;
  }

  await service.options.records
    .adapter(CLIENT_SNAPSHOT_MODEL)
    .upsert(digest(grantId), { grantId, extra: { ...client, clientId } }, GRANT_LIFETIME_SECONDS);
}

/** Saves a grant only for an eligible identity and revokes it if admission fails. */
async function allowAccess(
  { service, provider, params, mcp, context }: BrowserInteraction,
  pending: PendingLogin,
): Promise<InteractionResults | ConnectionRefusal> {
  const identity = await connectionIdentity(service, pending);
  if (identity === 'notListed' || identity === 'ownerLogin') {
    return identity;
  }

  const client = await service.resolveConsentClient(params.client_id);
  if (!client) {
    throw new errors.InvalidClient();
  }

  const accountId = pending.identity.userId;
  const grant = new provider.Grant({ accountId, clientId: params.client_id });
  grant.addOIDCScope(params.scope);
  grant.addResourceScope(params.resource, MCP_SCOPE);

  const grantId = await grant.save();
  try {
    await saveClientSnapshot(service, params.client_id, grantId, client);
    await service.options.records.addLogin(grantId, params.client_id, pending);

    if (identity === 'owner') {
      const registration = {
        ...client,
        userId: accountId,
        userEmail: pending.identity.email,
        clientId: params.client_id,
        requestedMcpId: 'label' in mcp ? null : mcp.id,
      };
      const outcome = await service.options.admission.admitOwner(registration, mcp, context.requestId);
      if (outcome !== 'admitted') {
        await service.options.records.revoke(grantId);

        return outcome;
      }
    }
  } catch (error) {
    await service.options.records.revoke(grantId);

    throw error;
  }

  return { login: { accountId, remember: false }, consent: { grantId } };
}

/** Rolls back a new grant if the library cannot persist the interaction result. */
async function resumeInteraction(
  { service, provider, request, reply }: BrowserInteraction,
  result: InteractionResults,
): Promise<string> {
  try {
    return await provider.interactionResult(request.raw, reply.raw, result, { mergeWithLastSubmission: false });
  } catch (error) {
    if (result.consent?.grantId) {
      await service.options.records.revoke(result.consent.grantId);
    }

    throw error;
  }
}

/** Accepts one same-origin decision from the browser holding this interaction. */
async function submitConsent(interaction: BrowserInteraction): Promise<FastifyReply> {
  const { service, provider, request, reply, uid, context } = interaction;
  const pending = await pendingLogin(interaction);
  if (!pending) {
    return rejectLogin(reply);
  }
  if (request.headers.origin !== provider.issuer) {
    return rejectLogin(reply, 403);
  }
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    return rejectLogin(reply);
  }

  const decision = decisionSchema.safeParse(request.body);
  if (!decision.success || !(await service.options.records.claim(PENDING_LOGIN_MODEL, uid))) {
    return rejectLogin(reply);
  }

  const result = decision.data === 'allow' ? await allowAccess(interaction, pending) : { error: ACCESS_DENIED };
  if (typeof result === 'string') {
    return refuseConnection(interaction, pending.identity.email, result);
  }

  const location = await resumeInteraction(interaction, result);
  service.log('info', oauthLogEvents[decision.data], context);

  return reply.redirect(location, 303);
}

/** Limits form parsing to the browser interaction routes. */
export function registerInteractions(app: RestApp, service: OAuthService): void {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    const decisions = new URLSearchParams(String(body)).getAll('decision');
    done(null, decisions.length === 1 ? decisions[0] : null);
  });

  const options = { schema: { hide: true, params: z.object({ uid: z.string() }) } };
  app.get(`${LOGIN_PATH}/:uid`, options, async (request, reply) =>
    withInteraction(service, request, reply, request.params.uid, startLogin),
  );
  app.get(`${LOGIN_PATH}/:uid/consent`, options, async (request, reply) =>
    withInteraction(service, request, reply, request.params.uid, showConsent),
  );
  app.post(`${LOGIN_PATH}/:uid/consent`, options, async (request, reply) =>
    withInteraction(service, request, reply, request.params.uid, submitConsent),
  );
}
