export const cloudflareErrors = {
  /** Cloudflare did not return a resource ID. */
  missingResourceId: (resource: string): Error => new Error(`Cloudflare did not return the ${resource} ID`),
};
