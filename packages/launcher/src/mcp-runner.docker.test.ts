import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { Launch } from '@mcp-platform/shared';
import Docker from 'dockerode';
import pino from 'pino';
import { INSTANCE_LABEL } from './container-settings.ts';
import { McpRunner } from './mcp-runner.ts';

const RUNNER_IMAGE = 'mcp-platform/mcp-runner:0.1.0';
const GUARD_IMAGE = 'mcp-platform/mcp-guard:0.1.0';

/** Prints which addresses it can reach, as "name=true". */
const PROBE = `
const net = require('node:net');
const reach = ([name, host, port]) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 4000 });
  const end = (ok) => { socket.destroy(); resolve(console.log(name + '=' + ok)); };
  socket.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});
Promise.all(JSON.parse(process.env.TARGETS).map(reach));`;

/** Needs Docker and both images: TEST_DOCKER=1 npm test */
describe('containers', { skip: !process.env.TEST_DOCKER, concurrency: 4 }, () => {
  const docker = new Docker();
  const instance = `mcp-test-${randomUUID().slice(0, 8)}`;
  const runner = new McpRunner({
    docker,
    instance,
    guardImage: GUARD_IMAGE,
    runnerImage: RUNNER_IMAGE,
    logger: pino({ level: 'silent' }),
  });
  const filters = { label: [`${INSTANCE_LABEL}=${instance}`] };
  const hostService = createServer((_request, response) => response.end('host'));
  let hostPort = 0;

  before(async () => {
    await runner.prepare();
    await new Promise<void>((resolve) => void hostService.listen(0, '0.0.0.0', resolve));
    hostPort = (hostService.address() as AddressInfo).port;
  });
  after(async () => {
    await runner.close();
    await runner.keepCaches([]);
    hostService.close();
    assert.deepEqual(await docker.listContainers({ all: true, filters }), [], 'every container is removed');
    await docker.getNetwork(`${instance}-mcps`).remove();
  });

  const launch = (mcp: string, args: string[], change: Partial<Launch> = {}): Launch => ({
    mcp,
    source: { type: 'image', image: RUNNER_IMAGE, args },
    env: {},
    allow: [],
    ...change,
  });
  const run = async (settings: Launch, { signal = new AbortController().signal, input = [] as string[] } = {}) => {
    const lines: string[] = [];
    const logs: string[] = [];
    const exitCode = await runner.run(
      settings,
      {
        onStarted: (write) => input.forEach(write),
        onOutput: (line) => lines.push(line),
        onLog: (line) => logs.push(line),
      },
      signal,
    );
    return { exitCode, lines, logs };
  };
  const containers = async (mcp: string) =>
    (await docker.listContainers({ filters })).filter(({ Names }) => Names[0]!.includes(`-${mcp}-`));
  const waitForMcp = async (mcp: string) => {
    for (let i = 0; i < 100; i++) {
      const found = await containers(mcp);
      if (found.length === 2) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`"${mcp}" did not start`);
  };

  test('reaches the internet, but no private address except an approved one', async () => {
    const network = await docker.getNetwork('bridge').inspect();
    const gateway = network.IPAM!.Config![0]!.Gateway;
    const targets = [
      ['internet', '1.1.1.1', 443],
      ['name', 'registry.npmjs.org', 443],
      ['host', 'host.docker.internal', hostPort],
      ['gateway', gateway, 22],
      ['metadata', '169.254.169.254', 80],
      ['router', '192.168.5.2', hostPort],
      ['ipv6', '2606:4700:4700::1111', 443],
    ];
    const env = { TARGETS: JSON.stringify(targets) };
    const closed = await run(launch('closed', ['node', '-e', PROBE], { env }));
    assert.deepEqual(closed.lines.sort(), [
      'gateway=false',
      'host=false',
      'internet=true',
      'ipv6=false',
      'metadata=false',
      'name=true',
      'router=false',
    ]);

    const allow = [{ host: 'host.docker.internal' as const, port: hostPort }];
    const other = createServer();
    await new Promise<void>((resolve) => void other.listen(0, '0.0.0.0', resolve));
    const otherPort = (other.address() as AddressInfo).port;
    const both = JSON.stringify([
      ['approved', 'host.docker.internal', hostPort],
      ['other', 'host.docker.internal', otherPort],
    ]);
    const open = await run(launch('open', ['node', '-e', PROBE], { env: { TARGETS: both }, allow }));
    other.close();
    assert.deepEqual(open.lines.sort(), ['approved=true', 'other=false']);
  });

  test('two MCPs cannot reach each other', async () => {
    const stop = new AbortController();
    const server = run(launch('server', ['node', '-e', 'require("http").createServer().listen(9000)']), stop);
    const guard = (await waitForMcp('server')).find(({ Names }) => Names[0]!.includes('-guard-'))!;
    const address = guard.NetworkSettings.Networks[`${instance}-mcps`]!.IPAddress;
    const env = { TARGETS: JSON.stringify([['peer', address, 9000]]) };
    assert.deepEqual((await run(launch('peer', ['node', '-e', PROBE], { env }))).lines, ['peer=false']);
    stop.abort(new Error('done'));
    await assert.rejects(server, /done/);
  });

  test('has no rights, no host files, and cannot read other values', async () => {
    const script = [
      'grep CapEff /proc/self/status',
      'grep NoNewPrivs /proc/self/status',
      'id -u',
      'ls /var/run/docker.sock /tunnel /data 2>&1 | grep -c "No such"',
      'cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/pids.max',
      'echo "$SECRET"',
    ].join('; ');
    const { lines } = await run(launch('rights', ['sh', '-c', script], { env: { SECRET: 'own value' } }));
    const values = lines.map((line) => line.replace(/\s+/g, ' '));
    assert.deepEqual(values, [
      'CapEff: 0000000000000000',
      'NoNewPrivs: 1',
      '1000',
      '3',
      '1073741824',
      '256',
      'own value',
    ]);
  });

  test('passes input and output through, and reports the exit code', async () => {
    const script = 'read line; echo "got $line"; echo problem >&2; exit 3';
    const result = await run(launch('echo', ['sh', '-c', script]), { input: ['{"text":"é\u2028"}'] });
    assert.deepEqual(result, { exitCode: 3, lines: ['got {"text":"é\u2028"}'], logs: ['problem'] });
  });

  test('stops the MCP when its guard ends, and when the Relay is gone', async () => {
    const guarded = run(launch('guarded', ['sleep', '60']));
    guarded.catch(() => {});
    const guard = (await waitForMcp('guarded')).find(({ Names }) => Names[0]!.includes('-guard-'))!;
    await docker.getContainer(guard.Id).kill();
    await assert.rejects(guarded, /network guard stopped/);
    assert.deepEqual(await containers('guarded'), []);

    const stop = new AbortController();
    const running = run(launch('stopped', ['sleep', '60']), stop);
    running.catch(() => {});
    await waitForMcp('stopped');
    stop.abort(new Error('The Relay closed the connection.'));
    await assert.rejects(running, /Relay closed/);
    assert.deepEqual(await containers('stopped'), []);
  });

  test('keeps a separate cache for each MCP, and starts a pinned package without internet', async () => {
    const source = { type: 'package' as const, command: 'npx' as const, args: ['-y', 'semver@7.7.3', '1.2.3'] };
    assert.deepEqual((await run(launch('cached', [], { source }))).lines, ['1.2.3']);
    // Nothing listens at this proxy, so the second start can only use the cache.
    const env = { HTTPS_PROXY: 'http://127.0.0.1:9' };
    assert.deepEqual((await run(launch('cached', [], { source, env }))).lines, ['1.2.3']);
    const other = await run(launch('other-cache', [], { source, env }));
    assert.notEqual(other.exitCode, 0, 'another MCP does not see this cache');

    await runner.keepCaches(['other-cache']);
    const { Volumes } = await docker.listVolumes({ filters });
    assert.deepEqual(
      Volumes.map(({ Name }) => Name),
      [`${instance}-cache-other-cache`],
    );
  });

  test('says clearly when an image does not exist', async () => {
    const source = { type: 'image' as const, image: 'mcp-platform/does-not-exist:1', args: [] };
    await assert.rejects(run(launch('missing', [], { source })), /does-not-exist|denied|not found/);
  });
});
