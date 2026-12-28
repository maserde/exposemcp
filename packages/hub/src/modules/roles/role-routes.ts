import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import { managementActor } from '@exposemcp/hub/http/management-actor.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, toPage } from '@exposemcp/hub/http/schemas.ts';
import { z } from 'zod';
import { createRoleSchema, roleSchema, updateRoleSchema } from './role-schemas.ts';
import type { RoleService } from './role-service.ts';
import { ROLES_PATH } from './roles-constants.ts';

/** Registers role reads and requires fresh authentication for all writes. */
export function registerRoleRoutes(app: RestApp, roles: RoleService): void {
  const tags = ['roles'];
  const params = z.object({ roleId: z.string() });
  const item = `${ROLES_PATH}/:roleId`;
  app.get(
    ROLES_PATH,
    {
      config: { action: 'roles.read' },
      schema: { tags, querystring: pageQuery, response: { 200: listOf(roleSchema) } },
    },
    async ({ query }) => toPage(await roles.list(), query),
  );
  app.get(
    item,
    {
      config: { action: 'roles.read' },
      schema: { tags, params, response: { 200: roleSchema } },
    },
    async ({ params }) => roles.get(params.roleId),
  );
  app.post(
    ROLES_PATH,
    {
      config: { action: 'roles.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, body: createRoleSchema, response: { 201: roleSchema } },
    },
    async (request, reply) => {
      const role = await roles.create(request.body, managementActor(request), request.id);
      return reply.code(201).header('location', `${ROLES_PATH}/${role.id}`).send(role);
    },
  );
  app.patch(
    item,
    {
      config: { action: 'roles.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, params, body: updateRoleSchema, response: { 200: roleSchema } },
    },
    async (request) => roles.update(request.params.roleId, request.body, managementActor(request), request.id),
  );
  app.delete(
    item,
    {
      config: { action: 'roles.manage' },
      preHandler: requireFreshLogin,
      schema: { tags, params, response: { 204: noContent } },
    },
    async (request, reply) => {
      await roles.delete(request.params.roleId, managementActor(request), request.id);
      return reply.code(204).send(null);
    },
  );
}
