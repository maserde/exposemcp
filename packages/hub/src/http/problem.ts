import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

interface FieldError {
  field: string;
  message: string;
}

/** An expected error of the HTTP API. The shape of the response is defined in ENG-04 and BE-34. */
export class HttpProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: FieldError[] | undefined;

  constructor(status: number, code: string, detail: string, errors?: FieldError[]) {
    super(detail);
    this.name = 'HttpProblem';
    this.status = status;
    this.code = code;
    this.errors = errors;
  }
}

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) {
    return parsed.data;
  }
  const errors = parsed.error.issues.map(({ path, message }) => ({ field: path.join('.'), message }));
  throw new HttpProblem(422, 'validation_failed', 'One or more fields are not valid.', errors);
}

export function sendProblem(
  error: FastifyError | HttpProblem,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const problem = toProblem(error);
  request.log[problem.status >= 500 ? 'error' : 'warn'](
    { event: 'http_request_failed', status: problem.status, code: problem.code, error },
    'A request failed',
  );
  return reply
    .code(problem.status)
    .type('application/problem+json')
    .send({ type: 'about:blank', ...problem, requestId: request.id });
}

function toProblem(error: FastifyError | HttpProblem): {
  title: string;
  status: number;
  code: string;
  detail: string;
  errors?: FieldError[];
} {
  if (error instanceof HttpProblem) {
    return {
      title: 'Request failed',
      status: error.status,
      code: error.code,
      detail: error.message,
      ...(error.errors && { errors: error.errors }),
    };
  }
  const status = error.statusCode ?? 500;
  if (status < 500) {
    return { title: 'Request failed', status, code: 'invalid_request', detail: error.message };
  }
  return {
    title: 'Internal error',
    status: 500,
    code: 'internal_error',
    detail: 'Something went wrong. Search the logs for the requestId.',
  };
}
