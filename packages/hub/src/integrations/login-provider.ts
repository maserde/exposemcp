export interface LoginIdentity {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  pictureUrl: string | null;
  authenticatedAtMs: number | null;
}

export interface StartLoginInput {
  redirectUri: string;
  freshLogin: boolean;
}

export interface LoginStart {
  url: string;
  state: string;
  codeVerifier: string;
}

export interface FinishLoginInput {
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

export type LoginCheck = { status: 'active'; refreshToken: string } | { status: 'refused' };

export interface LoginProvider {
  /** Starts a PKCE login, requiring a new sign-in when requested. */
  startLogin(input: StartLoginInput): Promise<LoginStart>;
  /** Exchanges the authorization code for an identity and a refresh token. */
  finishLogin(input: FinishLoginInput): Promise<LoginResult>;
  /** Builds a provider logout address or returns null for a local logout. */
  logoutUrl(logoutHint: string, returnTo: string): Promise<string | null>;
  /** Returns a renewed token or a definitive refusal and throws when the outcome is unknown. */
  checkLogin(refreshToken: string, requestId: string): Promise<LoginCheck>;
  /** Sends or resends a personal invitation. */
  invite(email: string, requestId: string): Promise<void>;
}
