import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, pageQuery } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import { PUBLIC_ADDRESSES_PATH } from './external-resources-constants.ts';
import { publicAddressSchema } from './public-address-schemas.ts';
import type { PublicAddresses } from './public-addresses.ts';

const tags = ['public-addresses'];

/** Registers the public address check and the owner-only repair route. */
export function registerPublicAddressRoutes(app: RestApp, addresses: PublicAddresses): void {
  app.get(
    PUBLIC_ADDRESSES_PATH,
    {
      config: { action: 'integrations.read' },
      schema: { tags, querystring: pageQuery, response: { 200: listOf(publicAddressSchema) } },
    },
    async () => ({ items: await addresses.check(), nextCursor: null }),
  );
  app.post(
    '/api/v1/public-addresses/repairs',
    {
      config: { action: 'owner_only' },
      schema: { tags, response: { 200: z.object({ items: z.array(publicAddressSchema) }) } },
    },
    async () => ({ items: await addresses.update({ repair: true }) }),
  );
}
