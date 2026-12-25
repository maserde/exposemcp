import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { type Launch, MAX_MESSAGE_BYTES } from '@mcp-platform/shared';
import type Docker from 'dockerode';
import type { Container } from 'dockerode';
import type { Logger } from 'pino';
import { cacheVolume, guardSettings, INSTANCE_LABEL, MCP_LABEL, mcpSettings } from './container-settings.ts';
import { splitLines } from './line-splitter.ts';

const GUARD_TIMEOUT_MS = 20_000;
/** Room for the JSON around a line, so that a message with it is never too large. */
const MAX_LINE_BYTES = MAX_MESSAGE_BYTES / 2;

export interface McpRunnerOptions {
  docker: Docker;
  instance: string;
  guardImage: string;
  runnerImage: string;
  logger: Logger;
}

export interface RunListener {
  onStarted: (write: (line: string) => void) => void;
  onOutput: (line: string) => void;
  onLog: (line: string) => void;
}

interface Run {
  mcp: string;
  stop: AbortController;
  done: Promise<unknown>;
}

/** Runs each MCP in its own container, behind its own network guard (BE-32, BE-40). */
export class McpRunner {
  readonly #options: McpRunnerOptions;
  readonly #network: string;
  readonly #runs = new Set<Run>();

  constructor(options: McpRunnerOptions) {
    this.#options = options;
    this.#network = `${options.instance}-mcps`;
  }

  /** Removes containers that a crash left behind, and creates the network of the guards. */
  async prepare(): Promise<void> {
    const { docker, instance, logger } = this.#options;
    const label = `${INSTANCE_LABEL}=${instance}`;
    const old = await docker.listContainers({ all: true, filters: { label: [label] } });
    await Promise.all(old.map(({ Id }) => remove(docker.getContainer(Id))));
    if (old.length > 0) {
      logger.warn({ event: 'old_containers_removed', count: old.length }, 'Removed containers of an earlier run');
    }
    const networks = await docker.listNetworks({ filters: { label: [label] } });
    if (!networks.some(({ Name }) => Name === this.#network)) {
      await docker.createNetwork({
        Name: this.#network,
        Labels: { [INSTANCE_LABEL]: instance },
        Options: { 'com.docker.network.bridge.enable_icc': 'false' },
      });
    }
  }

  /** Runs an MCP until it ends by itself or `signal` aborts. Its containers are always gone after that. */
  async run(launch: Launch, listener: RunListener, signal: AbortSignal): Promise<number> {
    const stop = new AbortController();
    const running = this.#run(launch, listener, AbortSignal.any([signal, stop.signal]));
    const run: Run = { mcp: launch.mcp, stop, done: running.catch(() => {}) };
    this.#runs.add(run);
    try {
      return await running;
    } finally {
      this.#runs.delete(run);
    }
  }

  /** Deletes the package caches of all other MCPs (BE-36). */
  async keepCaches(mcps: string[]): Promise<void> {
    const { docker, instance, logger } = this.#options;
    await this.#stopRuns(({ mcp }) => !mcps.includes(mcp));
    const { Volumes } = await docker.listVolumes({ filters: { label: [`${INSTANCE_LABEL}=${instance}`] } });
    for (const { Name, Labels } of Volumes) {
      const mcp = Labels?.[MCP_LABEL];
      if (mcp && !mcps.includes(mcp)) {
        await docker.getVolume(Name).remove();
        logger.info({ event: 'cache_deleted', mcp }, 'Deleted the package cache of a removed MCP');
      }
    }
  }

  close(): Promise<void> {
    return this.#stopRuns(() => true);
  }

  async #stopRuns(which: (run: Run) => boolean): Promise<void> {
    const runs = [...this.#runs].filter(which);
    for (const { stop } of runs) {
      stop.abort(new Error('The Launcher stopped the MCP.'));
    }
    await Promise.all(runs.map(({ done }) => done));
  }

  async #run(launch: Launch, listener: RunListener, signal: AbortSignal): Promise<number> {
    const { docker, instance, guardImage, runnerImage } = this.#options;
    const { mcp, source } = launch;
    const context = { instance, runId: randomUUID().slice(0, 8), guardImage, runnerImage, network: this.#network };
    const containers: Container[] = [];
    const create = async (settings: ReturnType<typeof mcpSettings>) => {
      signal.throwIfAborted();
      const container = await docker.createContainer(settings);
      containers.unshift(container);
      signal.throwIfAborted();
      return container;
    };
    try {
      await this.#pullMissing([guardImage, source.type === 'image' ? source.image : runnerImage], listener, signal);
      const guard = await create(guardSettings(launch, context));
      await this.#startGuard(guard, signal);
      if (source.type === 'package') {
        const Labels = { [INSTANCE_LABEL]: instance, [MCP_LABEL]: mcp };
        await docker.createVolume({ Name: cacheVolume(instance, mcp), Labels });
      }
      const container = await create(mcpSettings(launch, context, guard.id));
      return await this.#attach(container, guard, listener, signal);
    } finally {
      // The MCP first: without its guard it has no network, but it would still run.
      for (const container of containers) {
        await remove(container);
      }
    }
  }

  async #pullMissing(images: string[], { onLog }: RunListener, signal: AbortSignal): Promise<void> {
    const { docker, logger } = this.#options;
    for (const image of images) {
      signal.throwIfAborted();
      const exists = await docker
        .getImage(image)
        .inspect()
        .then(() => true, ignoreMissing);
      if (exists) {
        continue;
      }
      onLog(`Downloading the image ${image}`);
      logger.info({ event: 'image_pull_started', image }, 'Downloading an image');
      const stream = await docker.pull(image);
      await new Promise<void>((resolve, reject) => {
        docker.modem.followProgress(stream, (error) => (error ? reject(error) : resolve()));
      });
      logger.info({ event: 'image_pull_finished', image }, 'Downloaded an image');
    }
  }

  /** The MCP must not start before the rules are active. */
  async #startGuard(guard: Container, signal: AbortSignal): Promise<void> {
    const stream = await guard.attach({ stream: true, stdout: true, stderr: true });
    const output = new PassThrough();
    guard.modem.demuxStream(stream, output, output);
    const lines: string[] = [];
    const ready = new Promise<void>((resolve, reject) => {
      const fail = (reason: string) => reject(new Error(`${reason} ${lines.join(' ')}`.trim()));
      output.on(
        'data',
        splitLines((line) => (line === 'READY' ? resolve() : lines.push(line)), 100_000),
      );
      stream.on('error', reject);
      stream.on('end', () => fail('The network guard could not set its rules.'));
      AbortSignal.any([signal, AbortSignal.timeout(GUARD_TIMEOUT_MS)]).addEventListener('abort', () =>
        fail('The network guard did not start in time, or the MCP was stopped.'),
      );
    });
    ready.catch(() => {});
    await guard.start();
    await ready;
  }

  async #attach(container: Container, guard: Container, listener: RunListener, signal: AbortSignal): Promise<number> {
    const stream = await container.attach({ stream: true, hijack: true, stdin: true, stdout: true, stderr: true });
    const [stdout, stderr] = [new PassThrough(), new PassThrough()];
    container.modem.demuxStream(stream, stdout, stderr);
    const { promise: broken, reject } = Promise.withResolvers<never>();
    broken.catch(() => {});
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
    }
    stream.on('error', reject);
    const read = (source: PassThrough, onLine: (line: string) => void) => {
      const split = splitLines(onLine, MAX_LINE_BYTES);
      source.on('data', (chunk: Buffer) => {
        try {
          split(chunk);
        } catch (error) {
          reject(error);
        }
      });
    };
    read(stdout, listener.onOutput);
    read(stderr, listener.onLog);

    const guardEnded = guard.wait().then(() => {
      throw new Error('The network guard stopped, so the MCP was stopped too.');
    });
    guardEnded.catch(() => {});
    const ended = container.wait({ condition: 'next-exit' }) as Promise<{ StatusCode: number }>;
    ended.catch(() => {});
    try {
      await container.start();
      listener.onStarted((line) => void stream.write(`${line}\n`));
      const { StatusCode } = await Promise.race([ended, guardEnded, broken]);
      return StatusCode;
    } finally {
      signal.removeEventListener('abort', onAbort);
      stream.end();
    }
  }
}

function ignoreMissing(error: { statusCode?: number }): false {
  if (error.statusCode !== 404) {
    throw error;
  }
  return false;
}

/** Also stops a container that still runs. A container that is already gone is fine. */
async function remove(container: Container): Promise<void> {
  await container.stop({ t: 3 }).catch((error: { statusCode?: number }) => {
    // 304: it does not run any more.
    if (error.statusCode !== 304) {
      ignoreMissing(error);
    }
  });
  await container.remove({ force: true, v: true }).catch(ignoreMissing);
}
