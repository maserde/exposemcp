import { requireFreshLogin } from '@exposemcp/hub/http/console-session.ts';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, noContent, pageQuery, problemSchema, toPage } from '@exposemcp/hub/http/schemas.ts';
import { accessGroupIds, accessInput } from '@exposemcp/hub/modules/access-grants/access-grants-schemas.ts';
import { z } from 'zod';
import { createdUserSchema, sentInvitationSchema, userSchema, userToolSchema } from './user-schemas.ts';
import type { UserService } from './user-service.ts';
import { MAX_DIRECT_USER_MCPS, USER_INVITATIONS_SEGMENT, USERS_PATH } from './users-constants.ts';

const path = USERS_PATH;
const tags = ['users'];
const params = z.object({ userId: z.string() });
const change = {
  mcpIds: z.array(z.string()).min(1).max(MAX_DIRECT_USER_MCPS).optional(),
  access: accessInput.optional(),
  accessGroupIds: accessGroupIds.optional(),
};

/** Registers listed-user routes, including tool access and fresh-login checks for creation and updates. */
export function registerUserRoutes(app: RestApp, service: UserService): void {
  app.get(
    path,
    {
      config: { action: 'users.read' },
      schema: { tags, querystring: pageQuery, response: { 200: listOf(userSchema) } },
    },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(
    `${path}/:userId`,
    { config: { action: 'users.read' }, schema: { tags, params, response: { 200: userSchema } } },
    async (request) => service.get(request.params.userId),
  );
  app.get(
    `${path}/:userId/tools`,
    {
      config: { action: 'users.read' },
      schema: { tags, params, querystring: pageQuery, response: { 200: listOf(userToolSchema) } },
    },
    async ({ params, query }) => toPage(await service.tools(params.userId), query),
  );
  app.post(
    path,
    {
      config: { action: 'users.manage' },
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({ email: z.email().toLowerCase(), ...change }),
        response: { 201: createdUserSchema },
      },
    },
    async ({ body, id }, reply) => {
      const user = await service.create(body, id);
      return reply.code(201).header('location', `${path}/${user.id}`).send(user);
    },
  );
  app.post(
    `${path}/:userId/${USER_INVITATIONS_SEGMENT}`,
    {
      config: { action: 'users.manage' },
      schema: {
        tags,
        params,
        response: {
          200: sentInvitationSchema,
          404: problemSchema,
          409: problemSchema,
          422: problemSchema,
          502: problemSchema,
          503: problemSchema,
        },
      },
    },
    async ({ params: { userId }, id }) => service.invite(userId, id),
  );
  app.patch(
    `${path}/:userId`,
    {
      config: { action: 'users.manage' },
      preHandler: requireFreshLogin,
      schema: {
        tags,
        params,
        body: z.strictObject({ ...change, expectedAccessGroupIds: accessGroupIds.optional() }),
        response: { 200: userSchema },
      },
    },
    async (request) => service.update(request.params.userId, request.body),
  );
  app.delete(
    `${path}/:userId`,
    {
      config: { action: 'users.manage' },
      schema: {
        tags,
        params,
        description: 'Also blocks all apps of this person.',
        response: { 204: noContent },
      },
    },
    async (request, reply) => {
      await service.delete(request.params.userId);
      return reply.code(204).send(null);
    },
  );
}
