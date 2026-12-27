import { MAX_OWNER_API_PAGE_ROWS } from '@exposemcp/hub/http/http-constants.ts';
import { type ActivityItem, activityResult } from '@exposemcp/hub/modules/activity/activity-schema.ts';
import {
  API_KEYS_PATH,
  CLIENTS_PATH,
  CREDENTIAL_ID_PREFIX,
} from '@exposemcp/hub/modules/credentials/credentials-constants.ts';
import { MCP_ID_PREFIX } from '@exposemcp/hub/modules/mcps/mcps-constants.ts';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '@exposemcp/shared';
import { z } from 'zod';
import { DEFAULT_ACTIVITY_RESULT_ROWS, MAX_ACTIVITY_RESULT_ROWS, MAX_ACTIVITY_TIMESTAMP_MS } from './cli-constants.ts';
import { cliErrors } from './cli-errors.ts';
import type { CommandResult } from './command.ts';
import { type Command, type CommandInput, findOne, table } from './command.ts';
import type { Credential } from './credential-commands.ts';
import { listMcps } from './mcp-commands.ts';

interface ActivityFilters {
  limit: number;
  query: URLSearchParams;
}

const units = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS } as const;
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
  if (
    !Number.isFinite(time) ||
    time < -MAX_ACTIVITY_TIMESTAMP_MS ||
    time > MAX_ACTIVITY_TIMESTAMP_MS ||
    new Date(time).getUTCFullYear() < 0
  ) {
    throw cliErrors.invalidActivityTime(option);
  }
  return new Date(time).toISOString();
}

/** Validates activity filters and resolves credential and MCP names into query IDs. */
async function activityFilters(input: CommandInput): Promise<ActivityFilters> {
  const { client, key, mcp, result, since, until, user } = input.options;
  if (client !== undefined && key !== undefined) {
    throw cliErrors.clientAndKeyConflict();
  }
  if (mcp && mcp.length > 1) {
    throw cliErrors.tooManyActivityMcps();
  }
  const rawLimit = input.options.limit ?? String(DEFAULT_ACTIVITY_RESULT_ROWS);
  const limit = Number(rawLimit);
  if (!/^\d+$/.test(rawLimit) || limit < 1 || limit > MAX_ACTIVITY_RESULT_ROWS) {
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
      target.startsWith(CREDENTIAL_ID_PREFIX)
        ? target
        : findOne(
            await input.api.list<Credential>(client === undefined ? API_KEYS_PATH : CLIENTS_PATH),
            client === undefined ? 'API key' : 'client',
            target,
          ).id,
    );
  }
  const mcpName = mcp?.[0];
  if (mcpName !== undefined) {
    query.set('mcpId', mcpName.startsWith(MCP_ID_PREFIX) ? mcpName : findOne(await listMcps(input), 'MCP', mcpName).id);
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
        query.set('limit', String(Math.min(MAX_OWNER_API_PAGE_ROWS, limit - data.length)));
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
