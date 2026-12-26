import { z } from 'zod';
import { type ActivityItem, activityResult } from '../activity/activity-schema.ts';
import { CLIENTS, KEYS } from './cli-constants.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult } from './command.ts';
import { type Command, type CommandInput, findOne, table } from './command.ts';
import type { Credential } from './credential-commands.ts';
import { listMcps } from './mcp-commands.ts';

interface ActivityFilters {
  limit: number;
  query: URLSearchParams;
}

const units = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const utcDate = z.iso.date();
const isoTime = z.iso.datetime({ offset: true });

/** Both relative filters use the same clock; a date alone is midnight UTC. */
function timeFilter(value: string | undefined, now: number, option: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const duration = /^(\d+)([mhd])$/.exec(value);
  const time = duration
    ? now - Number(duration[1]) * units[duration[2] as keyof typeof units]
    : utcDate.safeParse(value).success || isoTime.safeParse(value).success
      ? Date.parse(value)
      : NaN;
  if (!Number.isFinite(time) || time < -8.64e15 || time > 8.64e15 || new Date(time).getUTCFullYear() < 0) {
    throw cliErrors.invalidActivityTime(option);
  }
  return new Date(time).toISOString();
}

async function activityFilters(input: CommandInput): Promise<ActivityFilters> {
  const { client, key, mcp, result, since, until, user } = input.options;
  if (client !== undefined && key !== undefined) {
    throw cliErrors.clientAndKeyConflict();
  }
  if (mcp && mcp.length > 1) {
    throw cliErrors.tooManyActivityMcps();
  }
  const rawLimit = input.options.limit ?? '50';
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || limit < 1 || limit > 1000) {
    throw cliErrors.invalidActivityLimit();
  }
  if (result !== undefined && !activityResult.safeParse(result).success) {
    throw cliErrors.invalidActivityResult();
  }
  const now = Date.now();
  const from = timeFilter(since, now, 'since');
  const to = timeFilter(until, now, 'until');
  const query = new URLSearchParams();
  const target = client ?? key;
  if (target !== undefined) {
    query.set(
      'credentialId',
      target.startsWith('crd_')
        ? target
        : findOne(
            await input.api.list<Credential>(client === undefined ? KEYS : CLIENTS),
            client === undefined ? 'API key' : 'client',
            target,
          ).id,
    );
  }
  const mcpName = mcp?.[0];
  if (mcpName !== undefined) {
    query.set('mcpId', mcpName.startsWith('mcp_') ? mcpName : findOne(await listMcps(input), 'MCP', mcpName).id);
  }
  if (user !== undefined) {
    query.set('userEmail', user);
  }
  if (result !== undefined) {
    query.set('result', result);
  }
  if (from !== undefined) {
    query.set('from', from);
  }
  if (to !== undefined) {
    query.set('to', to);
  }
  return { limit, query };
}

export const activityCommands: Record<string, Command> = {
  'activity list': {
    input: { maxArgs: 0, options: ['mcp', 'user', 'key', 'client', 'result', 'since', 'until', 'limit'] },
    usage:
      '[--user <email>] [--client <client>] [--key <key>] [--mcp <mcp>] [--result <result>] [--since <time>] [--until <time>] [--limit <number>]',
    help: 'Show tool calls. Dates use UTC. --until is exclusive. Use a period like 30m or a date or ISO time',
    run: async (input: CommandInput): Promise<CommandResult<ActivityItem[]>> => {
      const { limit, query } = await activityFilters(input);
      const data: ActivityItem[] = [];
      do {
        query.set('limit', String(Math.min(100, limit - data.length)));
        const page = await input.api.call<{ items: ActivityItem[]; nextCursor: string | null }>(
          'GET',
          `/api/v1/activity?${query}`,
        );
        data.push(...page.items);
        if (!page.nextCursor) {
          break;
        }
        query.set('cursor', page.nextCursor);
      } while (data.length < limit);
      return {
        data,
        text: table(
          data.map(({ time, userEmail, credentialName, mcp, tool, result, code, durationMs, requestId }) => [
            time,
            userEmail,
            credentialName,
            mcp,
            tool,
            code === null ? result : `${result} (${code})`,
            `${durationMs} ms`,
            requestId,
          ]),
          'There is no activity.',
        ),
      };
    },
  },
};
