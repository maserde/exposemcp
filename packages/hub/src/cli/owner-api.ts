import { request } from 'node:http';
import { MAX_OWNER_API_PAGE_ROWS } from '@exposemcp/hub/http/http-constants.ts';
import type { Page } from '@exposemcp/hub/http/schemas.ts';
import { cliErrors } from './cli-errors.ts';
import { terminalText } from './command.ts';

interface OwnerApiResponse {
  status: number;
  text: string;
}

/** Calls the REST API of the running Hub over its local socket (BE-43). */
export class OwnerApi {
  private readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  /** Calls the owner API, returning parsed JSON or undefined for an empty successful response. */
  async call<T = undefined>(method: string, path: string, body?: object): Promise<T> {
    const { status, text } = await send(this.socketPath, method, path, body);
    const data = text ? JSON.parse(text) : undefined;
    if (status >= 400) {
      const fields = (data?.errors ?? [])
        .map(
          (error: { field: string; message: string }) =>
            ` ${terminalText(error.field)}: ${terminalText(error.message)}`,
        )
        .join('');
      throw cliErrors.ownerRequestFailed(
        terminalText(String(data?.detail)),
        fields,
        terminalText(String(data?.code)),
        terminalText(String(data?.requestId)),
      );
    }
    return data;
  }

  /** Reads all pages of a list. */
  async list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `limit=${MAX_OWNER_API_PAGE_ROWS}${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      const page: Page<T> = await this.call('GET', `${path}?${query}`);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);
    return items;
  }
}

/** Sends a request over the owner socket and returns the HTTP status and raw response body. */
function send(socketPath: string, method: string, path: string, body?: object): Promise<OwnerApiResponse> {
  return new Promise((resolve, reject) => {
    const call = request(
      { socketPath, method, path, headers: body && { 'content-type': 'application/json' } },
      (response) => {
        let text = '';
        response
          .setEncoding('utf8')
          .on('data', (part: string) => (text += part))
          .on('end', () => resolve({ status: response.statusCode ?? 500, text }))
          .on('error', reject);
      },
    );
    call.on('error', (cause) => reject(cliErrors.ownerSocketUnreachable(cause)));
    call.end(body && JSON.stringify(body));
  });
}
