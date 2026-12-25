import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

interface FieldError {
  field: string;
  message: string;
}

/** An expected error of the HTTP API. The shape of the response is defined in ENG-04 and BE-34. */
export class HttpProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: FieldError[] | undefined;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: string,
    detail: string,
    { errors, headers = {} }: { errors?: FieldError[]; headers?: Record<string, string> } = {},
  ) {
    super(detail);
    this.name = 'HttpProblem';
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.headers = headers;
  }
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
    .headers(error instanceof HttpProblem ? error.headers : {})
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
  if (error.validation) {
    const errors = error.validation.map(({ instancePath, message = 'Not valid.' }) => ({
      field: instancePath.split('/').filter(Boolean).join('.'),
      message,
    }));
    return {
      title: 'Request failed',
      status: 422,
      code: 'validation_failed',
      detail: 'One or more fields are not valid.',
      errors,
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
