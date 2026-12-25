import type { Launch } from '@mcp-platform/shared';
import type { ContainerCreateOptions } from 'dockerode';

/** One Launcher manages only what has its own label, so several of them can use the same Docker. */
export const INSTANCE_LABEL = 'dev.mcp-platform.instance';
export const MCP_LABEL = 'dev.mcp-platform.mcp';

const MEBIBYTE = 1024 * 1024;
const LOCKED_DOWN = {
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges:true'],
  Privileged: false,
  Init: true,
  RestartPolicy: { Name: 'no' },
};

export interface ContainerContext {
  instance: string;
  /** Different for each start, because the old containers can still be stopping. */
  runId: string;
  guardImage: string;
  runnerImage: string;
  network: string;
}

const labels = ({ mcp }: Launch, { instance }: ContainerContext) => ({ [INSTANCE_LABEL]: instance, [MCP_LABEL]: mcp });
const containerName = ({ mcp }: Launch, { instance, runId }: ContainerContext, part: string) =>
  `${instance}-${part}-${mcp}-${runId}`;

export const cacheVolume = (instance: string, mcp: string) => `${instance}-cache-${mcp}`;

/** The guard sets the network rules. It runs only our own image, and gets no value from the MCP (BE-40). */
export function guardSettings(launch: Launch, context: ContainerContext): ContainerCreateOptions {
  return {
    name: containerName(launch, context, 'guard'),
    Image: context.guardImage,
    Labels: labels(launch, context),
    Env: [`ALLOW=${launch.allow.map(({ host, port }) => `${host}:${port}`).join(' ')}`],
    AttachStdout: true,
    AttachStderr: true,
    HostConfig: {
      ...LOCKED_DOWN,
      CapAdd: ['NET_ADMIN', 'NET_RAW'],
      ReadonlyRootfs: true,
      NetworkMode: context.network,
      ExtraHosts: ['host.docker.internal:host-gateway'],
      Sysctls: { 'net.ipv6.conf.all.disable_ipv6': '1' },
      Memory: 32 * MEBIBYTE,
      MemorySwap: 32 * MEBIBYTE,
      PidsLimit: 20,
    },
  };
}

/** Every Docker setting is written here. A Relay can only choose the program, its arguments and its variables (BE-32). */
export function mcpSettings(launch: Launch, context: ContainerContext, guardId: string): ContainerCreateOptions {
  const { source, env } = launch;
  const isPackage = source.type === 'package';
  const variables = isPackage ? { ...env, HOME: '/cache' } : env;
  return {
    name: containerName(launch, context, 'mcp'),
    Image: isPackage ? context.runnerImage : source.image,
    Labels: labels(launch, context),
    Cmd: isPackage ? [source.command, ...source.args] : source.args,
    Env: Object.entries(variables).map(([name, value]) => `${name}=${value}`),
    OpenStdin: true,
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    HostConfig: {
      ...LOCKED_DOWN,
      // Other images decide themselves where they write.
      ReadonlyRootfs: isPackage,
      Tmpfs: { '/tmp': `size=${256 * MEBIBYTE}` },
      Mounts: isPackage
        ? [{ Type: 'volume', Source: cacheVolume(context.instance, launch.mcp), Target: '/cache', ReadOnly: false }]
        : [],
      NetworkMode: `container:${guardId}`,
      Memory: 1024 * MEBIBYTE,
      MemorySwap: 1024 * MEBIBYTE,
      NanoCpus: 2_000_000_000,
      PidsLimit: 256,
      // The output of an MCP can contain private data, so Docker does not keep it.
      LogConfig: { Type: 'none', Config: {} },
    },
  };
}
