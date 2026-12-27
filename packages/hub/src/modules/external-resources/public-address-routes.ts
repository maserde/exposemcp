import { z } from 'zod';
import type { RestApp } from '../../http/rest-app.ts';
import { listOf, pageQuery } from '../../http/schemas.ts';
import { PUBLIC_ADDRESSES_PATH } from './external-resources-constants.ts';
import type { PublicAddresses } from './public-addresses.ts';

const tags = ['public-addresses'];
const addressSchema = z.object({
  type: z.enum(['tunnel', 'dns_record', 'oauth_resource', 'redirect_uri']),
  name: z.string(),
  status: z.enum(['ok', 'external', 'conflict', 'changed', 'missing', 'not_created', 'not_needed', 'unknown']),
  error: z.string().nullable(),
});

export type PublicAddressResponse = z.infer<typeof addressSchema>;

/** Registers owner routes to check public addresses or request a repair. */
export function registerPublicAddressRoutes(app: RestApp, addresses: PublicAddresses): void {
  app.get(
    PUBLIC_ADDRESSES_PATH,
    { schema: { tags, querystring: pageQuery, response: { 200: listOf(addressSchema) } } },
    async () => ({ items: await addresses.check(), nextCursor: null }),
  );
  app.post(
    '/api/v1/public-addresses/repairs',
    { schema: { tags, response: { 200: z.object({ items: z.array(addressSchema) }) } } },
    async () => ({ items: await addresses.update({ repair: true }) }),
  );
}
