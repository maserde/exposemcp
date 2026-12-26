import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { fallbackHttpProblems, httpLogEvents, httpProblemCodes, validationProblemDetail } from './http-constants.ts';
import type { ProblemDetails } from './schemas.ts';

interface HttpProblemOptions {
  errors?: FieldError[];
  headers?: Record<string, string>;
}

export interface FieldError {
  field: string;
  message: string;
}

/** An expected error of the HTTP API. The shape of the response is defined in ENG-04 and BE-34. */
export class HttpProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: FieldError[] | undefined;
  readonly headers: Record<string, string>;

  constructor(status: number, code: string, detail: string, { errors, headers = {} }: HttpProblemOptions = {}) {
    super(detail);
    this.name = 'HttpProblem';
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.headers = headers;
  }
}

/** Logs the failure and sends an HTTP problem with the request ID and any problem headers. */
export function sendProblem(
  error: FastifyError | HttpProblem,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  const problem = toProblem(error);
  request.log[problem.status >= 500 ? 'error' : 'warn'](
    { event: httpLogEvents.httpRequestFailed.event, status: problem.status, code: problem.code, error },
    httpLogEvents.httpRequestFailed.message,
  );
  return reply
    .code(problem.status)
    .headers(error instanceof HttpProblem ? error.headers : {})
    .type('application/problem+json')
    .send({ type: 'about:blank', ...problem, requestId: request.id });
}

/** Maps request failures to public problem details without exposing unexpected internal errors. */
function toProblem(error: FastifyError | HttpProblem): ProblemDetails {
  if (error instanceof HttpProblem) {
    return {
      title: fallbackHttpProblems.requestFailedTitle,
      status: error.status,
      code: error.code,
      detail: error.message,
      ...(error.errors && { errors: error.errors }),
    };
  }
  if (error.validation) {
    const errors = error.validation.map(({ instancePath, message = fallbackHttpProblems.invalidFieldMessage }) => ({
      field: instancePath.split('/').filter(Boolean).join('.'),
      message,
    }));
    return {
      title: fallbackHttpProblems.requestFailedTitle,
      status: 422,
      code: httpProblemCodes.validationFailed,
      detail: validationProblemDetail,
      errors,
    };
  }
  const status = error.statusCode ?? 500;
  if (status < 500) {
    return {
      title: fallbackHttpProblems.requestFailedTitle,
      status,
      code: fallbackHttpProblems.invalidRequestCode,
      detail: error.message,
    };
  }
  return {
    title: fallbackHttpProblems.internalErrorTitle,
    status: 500,
    code: fallbackHttpProblems.internalErrorCode,
    detail: fallbackHttpProblems.internalErrorDetail,
  };
}
