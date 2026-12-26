import { z } from 'zod';
import type { RestApp } from '../http/rest-app.ts';
import { listOf, noContent, pageQuery, timestamp, toPage } from '../http/schemas.ts';
import { requireFreshLogin } from '../login/login-routes.ts';
import type { UserService } from './user-service.ts';

const path = '/api/v1/users';
const tags = ['users'];
const params = z.object({ userId: z.string() });
const mcpIds = z.array(z.string()).min(1).max(100);
const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  mcpIds: z.array(z.string()),
  createdAt: timestamp,
  updatedAt: timestamp,
});

export function registerUserRoutes(app: RestApp, service: UserService): void {
  app.get(
    path,
    { schema: { tags, querystring: pageQuery, response: { 200: listOf(userSchema) } } },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(`${path}/:userId`, { schema: { tags, params, response: { 200: userSchema } } }, async (request) =>
    service.get(request.params.userId),
  );
  app.post(
    path,
    {
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({ email: z.email().toLowerCase(), mcpIds }),
        response: { 201: userSchema },
      },
    },
    async ({ body }, reply) => {
      const user = await service.create(body);
      return reply.code(201).header('location', `${path}/${user.id}`).send(user);
    },
  );
  app.patch(
    `${path}/:userId`,
    {
      preHandler: requireFreshLogin,
      schema: { tags, params, body: z.strictObject({ mcpIds }), response: { 200: userSchema } },
    },
    async (request) => service.update(request.params.userId, request.body),
  );
  app.delete(
    `${path}/:userId`,
    {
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
