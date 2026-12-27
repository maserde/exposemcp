import { z } from 'zod';
import { requireFreshLogin } from '../http/console-session.ts';
import type { RestApp } from '../http/rest-app.ts';
import { listOf, noContent, pageQuery, problemSchema, timestamp, toPage } from '../http/schemas.ts';
import { accessGroupIds, accessInput, accessSchema } from '../modules/access-grants/access-grants-schemas.ts';
import { MAX_DIRECT_USER_MCPS, USER_INVITATIONS_SEGMENT, USERS_PATH } from '../modules/users/users-constants.ts';
import type { UserService } from './user-service.ts';

const path = USERS_PATH;
const tags = ['users'];
const params = z.object({ userId: z.string() });
const change = {
  mcpIds: z.array(z.string()).min(1).max(MAX_DIRECT_USER_MCPS).optional(),
  access: accessInput.optional(),
  accessGroupIds: accessGroupIds.optional(),
};
export const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  mcpIds: z.array(z.string()),
  name: z.string().nullable(),
  pictureUrl: z.string().nullable(),
  accessGroupIds,
  access: accessSchema,
  createdAt: timestamp,
  updatedAt: timestamp,
});

export type UserResponse = z.infer<typeof userSchema>;

const replacedAccess = z.array(z.object({ clientId: z.string(), mcpId: z.string(), toolIds: z.array(z.string()) }));

export type ReplacedAccessResponse = z.infer<typeof replacedAccess>;

const sentInvitation = z.object({ status: z.literal('sent'), reason: z.null() });
const invitation = z.discriminatedUnion('status', [
  sentInvitation,
  z.object({ status: z.literal('failed'), reason: z.string() }),
]);
const createdUser = userSchema.extend({ replacedAccess, invitation });

export type CreateUserResponse = z.infer<typeof createdUser>;

const tool = z.object({
  id: z.string(),
  name: z.string(),
  mcpId: z.string(),
  sources: z.array(
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('direct') }),
      z.object({ type: z.literal('access_group'), accessGroupId: z.string() }),
    ]),
  ),
});

export type UserToolResponse = z.infer<typeof tool>;

/** Registers listed-user routes, including tool access and fresh-login checks for creation and updates. */
export function registerUserRoutes(app: RestApp, service: UserService): void {
  app.get(
    path,
    { schema: { tags, querystring: pageQuery, response: { 200: listOf(userSchema) } } },
    async ({ query }) => toPage(await service.list(), query),
  );
  app.get(`${path}/:userId`, { schema: { tags, params, response: { 200: userSchema } } }, async (request) =>
    service.get(request.params.userId),
  );
  app.get(
    `${path}/:userId/tools`,
    { schema: { tags, params, querystring: pageQuery, response: { 200: listOf(tool) } } },
    async ({ params, query }) => toPage(await service.tools(params.userId), query),
  );
  app.post(
    path,
    {
      preHandler: requireFreshLogin,
      schema: {
        tags,
        body: z.strictObject({ email: z.email().toLowerCase(), ...change }),
        response: { 201: createdUser },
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
      schema: {
        tags,
        params,
        response: {
          200: sentInvitation,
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
