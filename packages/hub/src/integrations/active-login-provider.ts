import { HttpProblem } from '@exposemcp/hub/http/problem.ts';
import { OidcConnection } from '@exposemcp/hub/integrations/oidc/oidc-connection.ts';
import { oidcLogEvents } from '@exposemcp/hub/integrations/oidc/oidc-constants.ts';
import { DiscoveryCache, testClient } from '@exposemcp/hub/integrations/oidc/oidc-discovery.ts';
import { safeOidcError } from '@exposemcp/hub/integrations/oidc/oidc-errors.ts';
import type { WorkOsConnection } from '@exposemcp/hub/integrations/workos/workos-connection.ts';
import type { HubSettingsStore } from '@exposemcp/hub/settings/hub-settings.ts';
import {
  type IntegrationSettings,
  type Integrations,
  integrationSchemas,
  type ProviderIdentity,
  type ProviderName,
} from '@exposemcp/hub/settings/integrations.ts';
import { integrationErrors, setupNeededErrors } from '@exposemcp/hub/settings/settings-errors.ts';
import type { Logger } from 'pino';
import type {
  FinishLoginInput,
  LoginCheck,
  LoginProvider,
  LoginResult,
  LoginStart,
  StartLoginInput,
} from './login-provider.ts';

interface ProviderOptions {
  integrations: Integrations;
  hubSettings: HubSettingsStore;
  workos: WorkOsConnection;
  logger: Logger;
}

export interface ProviderCandidate {
  provider: ProviderIdentity;
  values: IntegrationSettings<ProviderName>;
}

/** Validates a candidate before setup or repair without changing the active connection. */
export async function testProvider(
  options: ProviderOptions,
  name: ProviderName,
  input: unknown,
  redirectUri: string,
): Promise<ProviderCandidate> {
  const candidate = providerCandidate(name, input);

  await options.integrations.assertProvider(candidate.provider);
  await checkProviderConnection(options, candidate, redirectUri);

  return candidate;
}

/** Derives the exact provider identity from validated settings before contacting the provider. */
export function providerCandidate(name: ProviderName, input: unknown): ProviderCandidate {
  const values = integrationSchemas[name].parse(input);
  const identity = 'authkitUrl' in values ? values.authkitUrl : values.issuerUrl;

  return { provider: { name, identity }, values };
}

/** Tests the connection after the caller has checked the identity for its operation. */
export async function checkProviderConnection(
  { workos, logger }: Pick<ProviderOptions, 'workos' | 'logger'>,
  { provider: { name }, values }: ProviderCandidate,
  redirectUri: string,
): Promise<void> {
  if ('authkitUrl' in values) {
    await workos.test(values);
  } else {
    try {
      await testClient(values, redirectUri, name);

      const { event, message } = oidcLogEvents.settingsChecked;
      logger.info({ event, integration: name }, message);
    } catch (error) {
      const { event, message } = oidcLogEvents.operationFailed;
      logger.warn({ event, integration: name, operation: 'settings', error: safeOidcError(error) }, message);

      // The HTTP logger serializes causes, which may include a complete upstream response.
      if (error instanceof HttpProblem && error.cause !== undefined) {
        throw new HttpProblem(error.status, error.code, error.message);
      }

      throw error;
    }
  }
}

/** Resolves the currently selected login provider for every operation on a running Hub. */
export class ActiveLoginProvider implements LoginProvider {
  private readonly options: ProviderOptions;
  private readonly discovery = new DiscoveryCache();

  /** Retains settings stores, not a snapshot of the current selection. */
  constructor(options: ProviderOptions) {
    this.options = options;
  }

  /** Prevents an absent or inconsistent OIDC configuration from falling back to another identity. */
  private async current(): Promise<LoginProvider> {
    const { integrations, workos, logger } = this.options;
    const active = await integrations.activeProvider();
    if (!active || active.name === 'workos') {
      return workos;
    }

    const settings = await integrations.find(active.name);
    if (!settings || settings.issuerUrl !== active.identity) {
      throw setupNeededErrors.providerNotSetUp();
    }

    return new OidcConnection({
      settings,
      logger,
      discovery: this.discovery,
      offlinePrompt: active.name === 'oidc' ? 'consent' : undefined,
      freshPrompt: active.name === 'keycloak' ? 'login' : undefined,
    });
  }

  /** Only AuthKit redirects are automatically provisioned. */
  async managesRedirect(): Promise<boolean> {
    return ((await this.options.integrations.activeProvider())?.name ?? 'workos') === 'workos';
  }

  /** Tests and persists a repair only for an already configured Hub. */
  async update(name: ProviderName, input: unknown): Promise<void> {
    const hub = await this.options.hubSettings.find();
    if (!hub) {
      throw integrationErrors.providerChangeRequired();
    }

    const { provider, values } = await testProvider(this.options, name, input, `${hub.publicUrl}/auth/callback`);

    await this.options.integrations.updateProvider(provider, values);
  }

  /** Begins the requested browser login. */
  async startLogin(input: StartLoginInput): Promise<LoginStart> {
    return (await this.current()).startLogin(input);
  }

  /** Exchanges the matched browser callback. */
  async finishLogin(input: FinishLoginInput): Promise<LoginResult> {
    return (await this.current()).finishLogin(input);
  }

  /** Checks the stored subject before continuing access. */
  async checkLogin(refreshToken: string, requestId: string, userId: string): Promise<LoginCheck> {
    return (await this.current()).checkLogin(refreshToken, requestId, userId);
  }

  /** Resolves the logout destination after local logout. */
  async logoutUrl(logoutHint: string, returnTo: string): Promise<string | null> {
    return (await this.current()).logoutUrl(logoutHint, returnTo);
  }

  /** Reports whether invitation delivery is supported. */
  async invite(email: string, requestId: string, loginUrl: string): Promise<'sent' | 'link_only'> {
    return (await this.current()).invite(email, requestId, loginUrl);
  }
}
