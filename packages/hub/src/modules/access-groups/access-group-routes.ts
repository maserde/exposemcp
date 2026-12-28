import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import { managementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, resourceName, toPage } from '@exposemcp/hub/http/schemas.ts';
import { accessInput, accessSchema } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';
import { accessGroupSchema } from './access-group-schemas.ts';
import type { AccessGroupService } from './access-group-service.ts';
import { ACCESS_GROUPS_PATH } from './access-groups-constants.ts';

const path = ACCESS_GROUPS_PATH;
const tags = ['access-groups'];
const params = z.object({ accessGroupId: z.string() });
const input = z.strictObject({ name: resourceName, access: accessInput.optional() });
const patch = input.partial().extend({ expectedAccess: accessSchema.optional() });

/** Registers access group routes, requiring a fresh login for create, update, and delete. */
export function registerAccessGroupRoutes(app: RestApp, service: AccessGroupService): void {
  app.get(
    path,
    {
      config: { action: 'access_groups.read' },
      schema: { tags, querystring: pageQuery, response: { 200: listOf(accessGroupSchema) } },
    },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(
    `${path}/:accessGroupId`,
    { config: { action: 'access_groups.read' }, schema: { tags, params, response: { 200: accessGroupSchema } } },
    async ({ params }) => service.get(params.accessGroupId),
  );
  app.post(
    path,
    {
      config: { action: 'access_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, body: input, response: { 201: accessGroupSchema } },
    },
    async (request, reply) => {
      const created = await service.create(request.body, request.id, managementActor(request));
      return reply.code(201).header('location', `${path}/${created.id}`).send(created);
    },
  );
  app.patch(
    `${path}/:accessGroupId`,
    {
      config: { action: 'access_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, params, body: patch, response: { 200: accessGroupSchema } },
    },
    async (request) => service.update(request.params.accessGroupId, request.body, request.id, managementActor(request)),
  );
  app.delete(
    `${path}/:accessGroupId`,
    {
      config: { action: 'access_groups.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, params, response: { 204: noContent } },
    },
    async ({ params, id }, reply) => {
      await service.delete(params.accessGroupId, id);
      return reply.code(204).send(null);
    },
  );
}
