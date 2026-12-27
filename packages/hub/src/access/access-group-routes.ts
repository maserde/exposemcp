import { z } from 'zod';
import { requireFreshLogin } from '../http/console-session.ts';
import type { RestApp } from '../http/rest-app.ts';
import { listOf, noContent, pageQuery, resourceName, timestamp, toPage } from '../http/schemas.ts';
import { accessInput, accessSchema } from '../modules/access-grants/access-grants-schemas.ts';
import { ACCESS_GROUPS_PATH } from '../modules/access-groups/access-groups-constants.ts';
import type { AccessGroupService } from './access-group-service.ts';

const path = ACCESS_GROUPS_PATH;
const tags = ['access-groups'];
const params = z.object({ accessGroupId: z.string() });
const group = z.object({
  id: z.string(),
  name: resourceName,
  access: accessSchema,
  userCount: z.number().int(),
  apiKeyCount: z.number().int(),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type AccessGroupResponse = z.infer<typeof group>;
const input = z.strictObject({ name: resourceName, access: accessInput.optional() });
const patch = input.partial().extend({ expectedAccess: accessSchema.optional() });

/** Registers owner routes for access groups, requiring a fresh login for create, update, and delete. */
export function registerAccessGroupRoutes(app: RestApp, service: AccessGroupService): void {
  app.get(path, { schema: { tags, querystring: pageQuery, response: { 200: listOf(group) } } }, async ({ query }) =>
    toPage(await service.list(), query),
  );
  app.get(`${path}/:accessGroupId`, { schema: { tags, params, response: { 200: group } } }, async ({ params }) =>
    service.get(params.accessGroupId),
  );
  app.post(
    path,
    { preHandler: requireFreshLogin, schema: { tags, body: input, response: { 201: group } } },
    async ({ body, id }, reply) => {
      const created = await service.create(body, id);
      return reply.code(201).header('location', `${path}/${created.id}`).send(created);
    },
  );
  app.patch(
    `${path}/:accessGroupId`,
    { preHandler: requireFreshLogin, schema: { tags, params, body: patch, response: { 200: group } } },
    async ({ params, body, id }) => service.update(params.accessGroupId, body, id),
  );
  app.delete(
    `${path}/:accessGroupId`,
    { preHandler: requireFreshLogin, schema: { tags, params, response: { 204: noContent } } },
    async ({ params, id }, reply) => {
      await service.delete(params.accessGroupId, id);
      return reply.code(204).send(null);
    },
  );
}
