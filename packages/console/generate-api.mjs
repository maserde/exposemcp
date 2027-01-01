import { registerHooks } from 'node:module';
import { createRestApp } from '@exposemcp/hub/http/rest-app.ts';
import { registerSessionRoutes } from '@exposemcp/hub/modules/login/login-routes.ts';
import { registerMeRoutes } from '@exposemcp/hub/modules/me/me-routes.ts';
import { registerOwnerRoutes } from '@exposemcp/hub/server/owner-routes.ts';
import pino from 'pino';

// The generator cannot run on TypeScript 7 of the repository yet. This package has its own TypeScript 5 for it.
registerHooks({
  resolve: (name, context, next) =>
    next(name, name === 'typescript' ? { ...context, parentURL: import.meta.url } : context),
});
const { createClient } = await import('@hey-api/openapi-ts');

// No route runs here, so the routes need no services.
const app = createRestApp(pino({ level: 'silent' }));
app.register(async (hub) => {
  registerSessionRoutes(hub, {});
  registerMeRoutes(hub, {});
  hub.register(async (management) => registerOwnerRoutes(management, {}));
});
await app.ready();
const input = app.swagger();
await app.close();

await createClient({
  input,
  output: { path: process.argv[2] ?? 'src/api/generated', module: { extension: '.ts' } },
  plugins: ['@hey-api/typescript', '@hey-api/sdk', '@hey-api/client-fetch'],
  logs: { level: 'warn', file: false },
});
