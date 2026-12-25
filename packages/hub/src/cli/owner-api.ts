import { request } from 'node:http';

/** Calls the REST API of the running Hub over its local socket (BE-43). */
export class OwnerApi {
  readonly #socketPath: string;

  constructor(socketPath: string) {
    this.#socketPath = socketPath;
  }

  async call<T>(method: string, path: string, body?: object): Promise<T> {
    const { status, text } = await send(this.#socketPath, method, path, body);
    const data = text ? JSON.parse(text) : undefined;
    if (status >= 400) {
      const fields = (data?.errors ?? [])
        .map((error: { field: string; message: string }) => ` ${error.field}: ${error.message}`)
        .join('');
      throw new Error(`${data?.detail}${fields} (${data?.code}, requestId ${data?.requestId})`);
    }
    return data;
  }

  /** Reads all pages of a list. */
  async list<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`;
      const page: { items: T[]; nextCursor: string | null } = await this.call('GET', `${path}?${query}`);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor !== null);
    return items;
  }
}

function send(
  socketPath: string,
  method: string,
  path: string,
  body?: object,
): Promise<{ status: number; text: string }> {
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
    call.on('error', (cause) =>
      reject(new Error('The Hub is not running. Look at its logs with "docker compose logs hub".', { cause })),
    );
    call.end(body && JSON.stringify(body));
  });
}
