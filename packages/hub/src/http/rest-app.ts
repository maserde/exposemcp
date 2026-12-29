import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import {
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from '@fastify/type-provider-zod';
import fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyRequest,
  LogController,
  type RawServerDefault,
} from 'fastify';
import type { Logger } from 'pino';
import { MAX_BODY_BYTES } from './http-constants.ts';
import { httpErrors } from './http-errors.ts';
import { sendProblem } from './problem.ts';

/** A Fastify server or plugin that checks every input and output with a zod schema (BE-30). */
export type RestApp = FastifyInstance<
  RawServerDefault,
  IncomingMessage,
  ServerResponse,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** The parts that the public server and the local socket have in common. */
export function createRestApp(logger: Logger): RestApp {
  const app = fastify({
    loggerInstance: logger as FastifyBaseLogger,
    /** Supplies a fresh UUID for each request. */
    genReqId: (): ReturnType<typeof randomUUID> => randomUUID(),
    logController: new LogController({ disableRequestLogging: true, requestIdLogLabel: 'requestId' }),
    bodyLimit: MAX_BODY_BYTES,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(sendProblem);
  app.setNotFoundHandler((request, reply) => sendProblem(httpErrors.addressNotFound(), request, reply));
  app.decorateRequest('actor', null);
  app.decorateRequest('ownerChangeSaved', false);
  app.decorateRequest('ownerChangeDetails', null);
  app.decorateRequest('consoleSession', null);
  app.register(cookie);
  app.register(swagger, {
    openapi: { openapi: '3.1.0', info: { title: 'Hub API', version: '1' } },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });
  return app;
}

/** Lets the owner audit hook distinguish a committed change from a failure before persistence. */
export function markOwnerChangeSaved(request: FastifyRequest): (details?: OwnerChangeDetails) => void {
  return (details): void => {
    request.ownerChangeSaved = true;
    if (details) {
      request.ownerChangeDetails = details;
    }
  };
}

export type OwnerChangeDetails = { relayId: string; mcp: string } | { roleId: string | null };

declare module 'fastify' {
  interface FastifyRequest {
    ownerChangeSaved: boolean;
    ownerChangeDetails: OwnerChangeDetails | null;
  }
}
