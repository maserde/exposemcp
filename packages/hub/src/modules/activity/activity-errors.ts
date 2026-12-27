import { HttpProblem } from '@exposemcp/hub/http/problem.ts';

export class ActivityIntegrityError extends Error {}

export const activityErrors = {
  /** The activity database contains unknown migrations. */
  unknownMigrations: (): Error => new Error('The activity database contains unknown migrations.'),
  /** SQLite reported a database integrity failure. */
  integrityCheckFailed: (integrity: unknown): ActivityIntegrityError =>
    new ActivityIntegrityError(`SQLite quick_check: ${String(integrity)}`),
  /** The activity database could not be opened. */
  unavailable: (): HttpProblem => new HttpProblem(503, 'activity_unavailable', 'Activity is unavailable.'),
};
