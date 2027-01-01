import type { LogEvent } from '@exposemcp/shared';

export const hubLogEvents = {
  hubStarted: { event: 'hub_started', message: 'The Hub started' },
  consoleNotBuilt: {
    event: 'console_not_built',
    message: 'The console is not built, so the Hub has no start page. Run: npm run build -w @exposemcp/console',
  },
  hubStartFailed: { event: 'hub_start_failed', message: 'The Hub could not start' },
} as const satisfies Record<string, LogEvent>;

export const DEFAULT_ACTIVITY_DAYS = 30;

/** Local retention for all daily log files when Loki delivery is configured (BE-22, BE-23). */
export const LOG_RETENTION_WITH_LOKI_DAYS = 7;

export const APP_LOG_DAYS = 7;

export interface AuditRetention {
  auditDays: number;
  auditInputsDays: number;
}
export const DEFAULT_RETENTION: AuditRetention = { auditDays: 90, auditInputsDays: 30 };
