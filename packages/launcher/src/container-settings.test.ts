import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Launch, launchSchema } from '@mcp-platform/shared';
import { guardSettings, mcpSettings } from './container-settings.ts';

const context = { instance: 'platform', runId: 'run', guardImage: 'guard:1', runnerImage: 'runner:1', network: 'net' };
const launch: Launch = {
  mcp: 'grafana',
  source: { type: 'package', command: 'uvx', args: ['mcp-grafana@2.7.0'] },
  env: { TOKEN: 'secret', HOME: '/root' },
  allow: [{ host: 'host.docker.internal', port: 3847 }],
};

test('an MCP gets no rights, no host folder, and only the network of its guard', () => {
  for (const source of [launch.source, { type: 'image' as const, image: 'example/mcp:1', args: [] }]) {
    const { HostConfig, ...settings } = mcpSettings({ ...launch, source }, context, 'guard-id');
    assert.ok(HostConfig);
    assert.equal(HostConfig.Privileged, false);
    assert.deepEqual(HostConfig.CapDrop, ['ALL']);
    assert.equal(HostConfig.CapAdd, undefined);
    assert.equal(HostConfig.Binds, undefined);
    assert.equal(HostConfig.Devices, undefined);
    assert.deepEqual(HostConfig.SecurityOpt, ['no-new-privileges:true']);
    assert.equal(HostConfig.NetworkMode, 'container:guard-id');
    assert.ok((HostConfig.Mounts ?? []).every(({ Type }: { Type: string }) => Type === 'volume'));
    assert.ok(HostConfig.Memory && HostConfig.NanoCpus && HostConfig.PidsLimit);
    assert.equal(settings.Entrypoint, undefined);
  }
});

test('only a package gets a cache, and it cannot change the folder of the cache', () => {
  const packaged = mcpSettings(launch, context, 'guard-id');
  assert.deepEqual(packaged.HostConfig?.Mounts, [
    { Type: 'volume', Source: 'platform-cache-grafana', Target: '/cache', ReadOnly: false },
  ]);
  assert.deepEqual(packaged.Env, ['TOKEN=secret', 'HOME=/cache']);
  const image = mcpSettings({ ...launch, source: { type: 'image', image: 'a', args: [] } }, context, 'guard-id');
  assert.deepEqual(image.HostConfig?.Mounts, []);
});

test('the guard gets the approved addresses, but no value of the MCP', () => {
  const guard = guardSettings(launch, context);
  assert.deepEqual(guard.Env, ['ALLOW=host.docker.internal:3000']);
  assert.equal(guard.Image, 'guard:1');
  assert.deepEqual(guard.HostConfig?.CapAdd, ['NET_ADMIN', 'NET_RAW']);
  assert.equal(JSON.stringify(guard).includes('secret'), false);
});

test('refuses every request for something that is not in the list', () => {
  assert.ok(launchSchema.safeParse(launch).success);
  const image = (name: string) => ({ source: { type: 'image', image: name, args: [] } });
  const unsafe: object[] = [
    { privileged: true },
    { HostConfig: { Binds: ['/:/host'] } },
    { volumes: ['/var/run/docker.sock:/var/run/docker.sock'] },
    { capAdd: ['SYS_ADMIN'] },
    { networkMode: 'host' },
    { source: { ...launch.source, command: 'sh' } },
    { source: { ...launch.source, entrypoint: ['sh'] } },
    { mcp: '../other' },
    { mcp: 'a'.repeat(41) },
    { env: { 'A=B': 'x' } },
    { allow: [{ host: '10.0.0.0/8', port: 80 }] },
    { allow: [{ host: '10.0.0.1 -j ACCEPT', port: 80 }] },
    { allow: [{ host: 'router.local', port: 80 }] },
    { allow: [{ host: '10.0.0.1', port: 0 }] },
    image('--privileged'),
    image('name with space'),
  ];
  for (const change of unsafe) {
    assert.equal(launchSchema.safeParse({ ...launch, ...change }).success, false, JSON.stringify(change));
  }
});
