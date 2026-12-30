import { randomBytes } from 'node:crypto';
import { STYLE_NONCE_BYTES } from './oauth-constants.ts';

interface ConsentDetails {
  email: string;
  clientName: string;
  clientId: string;
  redirect: string;
  mcp: string;
  resource: string;
}

interface BrowserPage {
  headers: Record<string, string>;
  html: string;
}

/** Escapes untrusted values for HTML text nodes. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Keeps Cloudflare from replacing escaped consent text with a script-dependent email placeholder. */
function consentText(value: string): string {
  return `<!--email_off-->${escapeHtml(value)}<!--/email_off-->`;
}

/** Applies the same browser protections to both authorization pages. */
function browserPage(content: string): BrowserPage {
  const nonce = randomBytes(STYLE_NONCE_BYTES).toString('base64url');

  // No form-action: browsers also apply it to the redirect back to the client.
  const headers = {
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    'Cache-Control': 'no-store, no-transform',
    // no-referrer would replace the consent form's Origin with null.
    'Referrer-Policy': 'same-origin',
    'Content-Type': 'text/html; charset=utf-8',
  };

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>ExposeMCP</title>
    <style nonce="${nonce}">
      body {
        font: 1rem/1.5 system-ui;
        max-width: 34rem;
        margin: 8vh auto;
        padding: 1rem;
        overflow-wrap: anywhere;
      }
      button {
        padding: .7rem 1rem;
        margin-right: 1rem;
      }
    </style>
  </head>
  <body><main>${content}</main></body>
</html>`;

  return { headers, html };
}

/** Shows only a safe public error, never the provider exception. */
export function errorPage(message: string, email?: string): BrowserPage {
  const identity = email === undefined ? '' : `<p>Signed in as ${consentText(email)}</p>`;

  return browserPage(`
    <h1>Authorization failed</h1>
    ${identity}
    <p>${escapeHtml(message)}</p>
  `);
}

/** Distinguishes the unverified app name from the client and resource addresses. */
export function consentPage(details: ConsentDetails): BrowserPage {
  const hostname = URL.parse(details.clientId)?.hostname;
  const clientHost = hostname ? `<p>Client host: ${escapeHtml(hostname)}</p>` : '';

  return browserPage(`
    <h1>Allow access?</h1>
    <p>Signed in as ${consentText(details.email)}</p>
    <p>App: <bdi>${consentText(details.clientName)}</bdi> (chosen by the app, not verified)</p>
    ${clientHost}
    <p>Redirect: <bdi>${consentText(details.redirect)}</bdi></p>
    <p>MCP: ${escapeHtml(details.mcp)}<br>${consentText(details.resource)}</p>
    <form method="post">
      <button name="decision" value="allow">Allow</button>
      <button name="decision" value="cancel">Cancel</button>
    </form>
  `);
}
