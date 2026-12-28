import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';
import { listOf, problemSchema } from '@exposemcp/hub/http/schemas.ts';
import { activityErrors } from './activity-errors.ts';
import { activityItem, activityQuery } from './activity-schema.ts';
import type { ActivityStore } from './activity-store.ts';

/** Registers the activity query route, which reports unavailable when there is no activity store. */
export function registerActivityRoutes(app: RestApp, activity: ActivityStore | undefined): void {
  app.get(
    '/api/v1/activity',
    {
      config: { action: 'activity.read' },
      schema: {
        tags: ['activity'],
        summary: 'List tool call activity',
        querystring: activityQuery,
        response: { 200: listOf(activityItem), 503: problemSchema },
      },
    },
    async ({ query }) => {
      if (!activity) {
        throw activityErrors.unavailable();
      }
      return activity.list(query);
    },
  );
}
