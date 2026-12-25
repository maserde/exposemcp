import { request } from 'node:http';

/** Calls the REST API of the running Hub over its local socket. */
export async function callOwnerApi<T>(socketPath: string, method: string, path: string, body?: object): Promise<T> {
  const { status, text } = await send(socketPath, method, path, body);
  const data = text ? JSON.parse(text) : undefined;
  if (status >= 400) {
    const fields = (data?.errors ?? [])
      .map((error: { field: string; message: string }) => ` ${error.field}: ${error.message}`)
      .join('');
    throw new Error(`${data?.detail}${fields} (${data?.code}, requestId ${data?.requestId})`);
  }
  return data;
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
