import type { ExternalResources, FoundResource } from '@exposemcp/hub/integrations/external-resource.ts';
import { NotFoundException, type WorkOS } from '@workos-inc/node';
import { z } from 'zod';

type GetSdk = () => Promise<WorkOS>;

const resourceSchema = z.object({ id: z.string().min(1), uri: z.string().min(1) });
const pageSchema = z.object({
  data: z.array(resourceSchema),
  list_metadata: z.object({ after: z.string().min(1).nullish() }),
});

/** Removes previously managed MCP resources only by saved WorkOS ID. */
export function oauthResources(sdk: GetSdk): Pick<ExternalResources, 'delete'> {
  return removal(sdk, '/user_management/authkit_oauth_resources');
}

/** Manages login redirect URIs using literal matches. */
export function redirectUris(sdk: GetSdk): ExternalResources {
  const path = '/user_management/redirect_uris';

  return {
    ...removal(sdk, path),
    /** Scans redirect pages for a literal address. */
    async find(name: string): Promise<FoundResource | null> {
      const client = await sdk();
      let after: string | null | undefined;
      do {
        const { data: body } = await client.get(path, { query: { order: 'asc', ...(after && { after }) } });
        const { data, list_metadata } = pageSchema.parse(body);

        const found = data.find((entry) => entry.uri === name);
        if (found) {
          return { id: found.id, name: found.uri, matches: true };
        }

        after = list_metadata.after;
      } while (after);

      return null;
    },
    /** Creates once, even if the response is lost. */
    async create(name: string): Promise<string> {
      const client = await sdk();
      const { data } = await client.post(path, { uri: name }, { maxRetries: 0 });

      return resourceSchema.parse(data).id;
    },
  };
}

/** Shares idempotent deletion between active redirects and obsolete MCP entries. */
function removal(sdk: GetSdk, path: string): Pick<ExternalResources, 'delete'> {
  return {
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
