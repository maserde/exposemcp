import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { RUNNER_PAIRING_PATH, runnerPairedSchema, runnerPairingSchema } from '@mcp-platform/shared';
import type { Logger } from 'pino';
import { pairRunner } from './pairing-store.ts';

const BODY_LIMIT = 10_000;

/** Handles only the local pairing route. */
export async function handlePairingRequest(
  request: IncomingMessage,
  response: ServerResponse,
  file: string,
  logger: Logger,
  onPaired: () => Promise<void>,
): Promise<void> {
  const requestId = randomUUID();
  const problem = (status: number, code: string, title: string) => {
    response.writeHead(status, { 'content-type': 'application/problem+json', connection: 'close' });
    response.end(JSON.stringify({ type: 'about:blank', status, code, title, requestId }));
  };
  if (request.method !== 'POST' || request.url !== RUNNER_PAIRING_PATH) {
    problem(404, 'not_found', 'Not found.');
    return;
  }
  if (request.headers.origin !== undefined) {
    problem(403, 'origin_refused', 'Browser requests are not allowed.');
    return;
  }
  try {
    const body = await readBody(request);
    if (body === null) {
      problem(413, 'body_too_large', 'The pairing request is too large.');
      return;
    }
    let input: unknown;
    try {
      input = JSON.parse(body);
    } catch (error) {
      logger.debug(
        { event: 'runner_pairing_invalid_json', requestId, errorType: error instanceof Error ? error.name : 'unknown' },
        'The host runner pairing request was not valid JSON',
      );
      problem(400, 'invalid_request', 'The pairing request is not valid.');
      return;
    }
    const parsed = runnerPairingSchema.safeParse(input);
    if (!parsed.success && !parsed.error.issues.every(({ path }) => path[0] === 'token')) {
      problem(400, 'invalid_request', 'The pairing request is not valid.');
      return;
    }
    const pairing = parsed.success ? await pairRunner(file, parsed.data) : null;
    if (!pairing) {
      logger.warn({ event: 'runner_pairing_refused', requestId }, 'Host runner pairing was refused');
      problem(401, 'pairing_refused', 'The pairing token is not valid.');
      return;
    }
    await onPaired();
    logger.info({ event: 'runner_paired', requestId, runnerId: pairing.runnerId }, 'Paired the host runner');
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(runnerPairedSchema.parse(pairing)));
  } catch (error) {
    logger.error({ event: 'runner_pairing_failed', requestId, error }, 'Could not complete host runner pairing');
    if (!response.headersSent && !response.destroyed) {
      problem(500, 'pairing_failed', 'Could not complete host runner pairing.');
    }
  }
}

/** Stops buffering at the body limit without destroying the socket before the 413 response. */
async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > BODY_LIMIT) {
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length).toString('utf8');
}
