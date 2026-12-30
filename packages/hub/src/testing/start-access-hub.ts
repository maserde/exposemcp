import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { online, startTestHub } from './start-test-hub.ts';

type TestHub = Awaited<ReturnType<typeof startTestHub>>;
export type TestResponse = Awaited<ReturnType<TestHub['owner']>>;
export type ExposedMcp = Awaited<ReturnType<TestHub['expose']>>;

interface ToolListBody {
  result: { tools: NamedTool[] };
}
interface NamedTool {
  name: string;
}
interface ToolListResponse {
  body: ToolListBody;
}
interface AccessFixture extends TestHub {
  relay: Awaited<ReturnType<TestHub['connectRelay']>>;
  files: ExposedMcp;
  db: ExposedMcp;
  createKey: (access: object[], expiresAt?: string) => Promise<TestResponse>;
  toolId: (mcpId: string, name: string) => Promise<string>;
  readLogs: (type: string) => Promise<any[]>;
}

const inAnHour = (): string => new Date(Date.now() + 3_600_000).toISOString();
/** Returns the tool names of a tool list response. */
export const toolNames = (response: ToolListResponse): string[] => response.body.result.tools.map(({ name }) => name);

/** Starts a Hub with one Relay and two exposed MCPs, and helpers to create keys and read logs. */
export async function startAccessHub(t: TestContext): Promise<AccessFixture> {
  const hub = await startTestHub(t);
  await hub.logIn();
  const relay = await hub.connectRelay('home', [online('files', ['read', 'write']), online('db', ['query'])]);
  const [files, db] = [await hub.expose('files'), await hub.expose('db')];
  const createKey = async (access: object[], expiresAt: string = inAnHour()): Promise<TestResponse> =>
    hub.owner('POST', '/api/v1/api-keys', { body: { name: 'script', expiresAt, access } });
  const toolId = async (mcpId: string, name: string): Promise<string> =>
    (await hub.owner('GET', `/api/v1/mcps/${mcpId}/tools`)).body.items.find((tool: any) => tool.name === name)?.id;
  const readLogs = async (type: string): Promise<any[]> => {
    const files = (await readdir(hub.paths.logs)).filter((file) => file.startsWith(`${type}-2`));
    const texts = await Promise.all(files.map((file) => readFile(join(hub.paths.logs, file), 'utf8')));
    return texts
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  return { ...hub, relay, files, db, createKey, toolId, readLogs };
}
