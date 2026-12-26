import type { RestApp } from '../http/rest-app.ts';
import { listOf, problemSchema } from '../http/schemas.ts';
import { activityItem, activityQuery } from './activity-schema.ts';
import { type ActivityStore, activityUnavailable } from './activity-store.ts';

export function registerActivityRoutes(app: RestApp, activity: ActivityStore | undefined): void {
  app.get(
    '/api/v1/activity',
    {
      schema: {
        tags: ['activity'],
        summary: 'List tool call activity',
        querystring: activityQuery,
        response: { 200: listOf(activityItem), 503: problemSchema },
      },
    },
    async ({ query }) => {
      if (!activity) {
        throw activityUnavailable();
      }
      return activity.list(query);
    },
  );
}
