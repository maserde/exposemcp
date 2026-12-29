import { isDeepStrictEqual } from 'node:util';
import type { HubSettings } from '@exposemcp/hub/settings/hub-settings.ts';

const LOCAL_HOSTNAMES = /^(localhost|.+\.localhost|127\..+|0\.0\.0\.0|\[.*])$/;

export type OwnerIdentity = Pick<HubSettings, 'ownerUserId' | 'ownerEmail'>;

/** Identifies the owner's client by WorkOS ID, or by saved email only before that ID is known. */
export function isOwnerClient(userId: string | null, userEmail: string | null, owner: OwnerIdentity | null): boolean {
  if (!owner) {
    return false;
  }
  if (owner.ownerUserId !== null) {
    return userId === owner.ownerUserId;
  }
  return userEmail?.toLowerCase() === owner.ownerEmail.toLowerCase();
}

/**
 * The login code of an app goes only to its redirect addresses, so nobody else can use a copy of them (BE-46).
 * This is not true for addresses on the computer of the user, or for app links such as `cursor://`.
 */
export function canRemember(redirectUris: string[]): boolean {
  return (
    redirectUris.length > 0 &&
    redirectUris.every((uri) => {
      const url = URL.parse(uri);
      return url?.protocol === 'https:' && !LOCAL_HOSTNAMES.test(url.hostname);
    })
  );
}

/** One more or one less address makes it another app. */
export function isSameApp(known: string[], other: string[]): boolean {
  return canRemember(known) && isDeepStrictEqual(new Set(known), new Set(other));
}
