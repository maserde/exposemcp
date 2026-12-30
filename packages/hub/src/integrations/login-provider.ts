export interface LoginIdentity {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  pictureUrl: string | null;
  authenticatedAtMs: number | null;
}

export interface StartLoginInput {
  requestId?: string;
  redirectUri: string;
  freshLogin: boolean;
}

export interface LoginStart {
  url: string;
  state: string;
  codeVerifier: string;
}

export interface FinishLoginInput {
  callbackUrl: URL;
  expectedState: string;
  loginStartedAtMs: number | null;
  code: string;
  codeVerifier: string;
  requestId: string;
}

export interface ProviderLogin {
  identity: LoginIdentity;
  refreshToken: string;
}

export interface LoginResult extends ProviderLogin {
  logoutHint: string | null;
}

export interface RenewedLogin {
  status: 'active';
  refreshToken: string;
  identity?: LoginIdentity;
  identityFailure?: 'unavailable';
}

export type LoginCheck = RenewedLogin | { status: 'refused' };

export interface LoginProvider {
  /** Starts a PKCE login, requiring a new sign-in when requested. */
  startLogin(input: StartLoginInput): Promise<LoginStart>;
  /** Exchanges the authorization code for an identity and a refresh token. */
  finishLogin(input: FinishLoginInput): Promise<LoginResult>;
  /** Builds a provider logout address or returns null for a local logout. */
  logoutUrl(logoutHint: string, returnTo: string): Promise<string | null>;
  /** Returns a renewed token or a definitive refusal and throws when the outcome is unknown. */
  checkLogin(refreshToken: string, requestId: string, userId: string): Promise<LoginCheck>;
  /** Sends or resends a personal invitation. */
  invite(email: string, requestId: string, loginUrl: string): Promise<'sent' | 'link_only'>;
}
