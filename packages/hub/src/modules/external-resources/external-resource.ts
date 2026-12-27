/** Everything that the Hub creates at Cloudflare and WorkOS (BE-18). */
export type ExternalResourceType = 'tunnel' | 'dns_record' | 'oauth_resource' | 'redirect_uri';

export interface FoundResource {
  id: string;
  /** The name of what was found. A wildcard address can cover another name. */
  name: string;
  /** False when something with this name exists, but does not do what the Hub needs. */
  matches: boolean;
}

/** One kind of resource at Cloudflare or WorkOS. It knows nothing about who created a resource. */
export interface ExternalResources {
  /** Reads only. Returns null when nothing uses this name. */
  find(name: string): Promise<FoundResource | null>;
  /** Creates the resource and returns its ID. Never changes or replaces an existing one. */
  create(name: string): Promise<string>;
  /** Sets the values back and keeps the ID. Without it, a repair deletes the resource and creates it again. */
  restore?(id: string): Promise<void>;
  /** Deletes by ID only. A resource that is already gone is not an error. */
  delete(id: string): Promise<void>;
}
