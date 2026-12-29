import { httpErrors } from '@exposemcp/hub/http/http-errors.ts';
import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export const credentialErrors = {
  /** Only unlimited callers may change or delete the owner's clients. */
  ownerClient: (): HttpProblem =>
    new HttpProblem(403, 'owner_client', 'Only the Hub owner can change or delete this client.'),
  /** Denies access to this MCP without revealing the source of the grants. */
  credentialAccessDenied: (): HttpProblem =>
    new HttpProblem(403, 'access_denied', 'This credential has no access to this MCP.'),
  /** The requested API key expiration is not in the future. */
  expirationMustBeFuture: (): HttpProblem =>
    httpErrors.invalidFields([{ field: 'expiresAt', message: 'Must be in the future.' }]),
  /** The client app has a redirect address that prevents remembering it. */
  cannotRememberApp: (): HttpProblem =>
    httpErrors.invalidFields([
      {
        field: 'rememberApp',
        message: 'Works only for apps whose redirect addresses are all public https:// addresses.',
      },
    ]),
  /** A revoked API key cannot be reactivated. */
  apiKeyRevoked: (): HttpProblem =>
    new HttpProblem(409, 'api_key_revoked', 'A revoked API key cannot be used again. Create a new one.'),
  /** No credential has this ID. */
  credentialNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`),
  /** The listed user owns the access of this client. */
  clientFollowsUser: (): HttpProblem =>
    new HttpProblem(409, 'client_follows_user', 'Change the access of the listed user instead.'),
};
