import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { RestApp } from '@exposemcp/hub/http/rest-app.ts';

const INLINE_SCRIPTS = /<script\b[^>]*>([\s\S]*?)<\/script>/g;

/** Allows only the scripts that are in the built page, and requests only to the Hub itself. */
function contentSecurityPolicy(html: string): string {
  const scripts = [...html.matchAll(INLINE_SCRIPTS)].map(
    ([, code = '']) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`,
  );

  // Reka UI positions its menus and dialogs with style attributes, so styles must be 'unsafe-inline'.
  return [
    "default-src 'none'",
    `script-src ${scripts.join(' ')}`,
    "style-src 'unsafe-inline'",
    'font-src data:',
    'img-src data:',
    "connect-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}

/** Serves the built console, one HTML file, on the start page of the Hub (FE-03). */
export async function registerConsolePage(app: RestApp, file: string): Promise<void> {
  const html = await readFile(file, 'utf8');
  const headers = {
    'Content-Security-Policy': contentSecurityPolicy(html),
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  };

  app.get('/', { schema: { hide: true } }, async (_request, reply) => reply.headers(headers).send(html));
}
