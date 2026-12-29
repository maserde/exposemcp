import {
  MAX_REGISTRATIONS_PER_ADDRESS,
  MAX_TRACKED_REGISTRATION_ADDRESSES,
  REGISTRATION_WINDOW_MS,
} from './oauth-constants.ts';

/** Tracks sliding windows without evicting an address that is still limited. */
export class RegistrationLimit {
  private readonly addresses = new Map<string, number[]>();

  /** Drops idle buckets after the last request expires. */
  prune(): void {
    const cutoff = Date.now() - REGISTRATION_WINDOW_MS;
    for (const [address, times] of this.addresses) {
      if (times.at(-1)! <= cutoff) {
        this.addresses.delete(address);
      }
    }
  }

  /** Rejects requests above the rolling quota and fails closed at capacity. */
  accept(address: string): boolean {
    const now = Date.now();
    const active = this.addresses.get(address)?.filter((time) => now - time < REGISTRATION_WINDOW_MS) ?? [];
    if (active.length >= MAX_REGISTRATIONS_PER_ADDRESS) {
      return false;
    }
    if (!this.addresses.has(address) && this.addresses.size >= MAX_TRACKED_REGISTRATION_ADDRESSES) {
      return false;
    }

    this.addresses.set(address, [...active, now]);

    return true;
  }
}
