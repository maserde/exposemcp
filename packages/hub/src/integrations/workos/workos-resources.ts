import { NotFoundException, type WorkOS } from '@workos-inc/node';
import { z } from 'zod';
import type { ExternalResources, FoundResource } from '../../modules/external-resources/external-resource.ts';

type GetSdk = () => Promise<WorkOS>;

const resourceSchema = z.object({ id: z.string().min(1), uri: z.string().min(1) });
const pageSchema = z.object({
  data: z.array(resourceSchema),
  list_metadata: z.object({ after: z.string().min(1).nullish() }),
});

/** Manages MCP resource indicators, including leftmost hostname wildcards. */
export function oauthResources(sdk: GetSdk): ExternalResources {
  return workosResources(sdk, '/user_management/authkit_oauth_resources', matchesHostnameWildcard);
}

/** Manages login redirect URIs using literal matches. */
export function redirectUris(sdk: GetSdk): ExternalResources {
  return workosResources(sdk, '/user_management/redirect_uris');
}

/** Shares the WorkOS transport and paging rules across both collections. */
function workosResources(
  sdk: GetSdk,
  path: string,
  matchesFallback?: (pattern: string, name: string) => boolean,
): ExternalResources {
  return {
    /** Checks every page; a literal address wins over a wildcard on any page. */
    async find(name: string): Promise<FoundResource | null> {
      const client = await sdk();
      let after: string | null | undefined;
      let exact: z.infer<typeof resourceSchema> | undefined;
      let fallback: z.infer<typeof resourceSchema> | undefined;
      do {
        const { data: body } = await client.get(path, { query: { order: 'asc', ...(after && { after }) } });
        const { data, list_metadata } = pageSchema.parse(body);
        for (const entry of data) {
          if (entry.uri === name) {
            exact ??= entry;
          } else if (exact === undefined && fallback === undefined && matchesFallback?.(entry.uri, name)) {
            fallback = entry;
          }
        }
        after = list_metadata.after;
      } while (after);
      const found = exact ?? fallback;
      return found ? { id: found.id, name: found.uri, matches: true } : null;
    },
    /** Creates once, even if the response is lost. */
    async create(name: string): Promise<string> {
      const client = await sdk();
      const { data } = await client.post(path, { uri: name }, { maxRetries: 0 });
      return resourceSchema.parse(data).id;
    },
    /** Missing IDs are already deleted; all other errors stay visible. */
    async delete(id: string): Promise<void> {
      const client = await sdk();
      try {
        await client.delete(`${path}/${encodeURIComponent(id)}`);
      } catch (error) {
        if (!(error instanceof NotFoundException)) {
          throw error;
        }
      }
    },
  };
}

/** Compares the raw address so URL normalization cannot alter the literal parts. */
function matchesHostnameWildcard(pattern: string, name: string): boolean {
  const [prefix, suffix, extra] = pattern.split('*');
  if (prefix === undefined || suffix === undefined || extra !== undefined) {
    return false;
  }
  if (!name.startsWith(prefix) || !name.endsWith(suffix) || name.length <= prefix.length + suffix.length) {
    return false;
  }
  const replacement = name.slice(prefix.length, name.length - suffix.length);
  if (!/^[a-z\d_-]+$/i.test(replacement)) {
    return false;
  }
  const hostname = URL.parse(pattern)?.hostname;
  if (!hostname?.split('.')[0]?.includes('*')) {
    return false;
  }
  return URL.parse(name)?.hostname === hostname.replace('*', replacement.toLowerCase());
}
