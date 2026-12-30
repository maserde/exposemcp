import { randomBytes } from 'node:crypto';
import { STYLE_NONCE_BYTES } from './oauth-constants.ts';

export interface ConsentTools {
  names: string[];
  /** Says why the list is empty. */
  emptyMessage: string;
}

interface ConsentDetails {
  email: string;
  clientName: string;
  clientId: string;
  redirect: string;
  mcp: string;
  resource: string;
  tools: ConsentTools;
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
      .tools {
        max-height: 12rem;
        overflow-y: auto;
        border: 1px solid;
        margin: .5rem 0 1.5rem;
        padding: .5rem 1rem .5rem 2rem;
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

/** Shows the number of tools and their names in a box with its own scroll, so the buttons stay in reach. */
function toolList({ names, emptyMessage }: ConsentTools): string {
  if (names.length === 0) {
    return `<h2>Tools</h2>
    <p>${escapeHtml(emptyMessage)}</p>`;
  }

  const count = names.length === 1 ? '1 tool' : `${names.length} tools`;
  const items = names.map((name) => `<li>${consentText(name)}</li>`).join('\n        ');

  // The tool names come from a private MCP, so each one is escaped like the other values on this page.
  return `<h2>This client will get ${count} of this MCP</h2>
    <ul class="tools" tabindex="0">
        ${items}
    </ul>`;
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
    ${toolList(details.tools)}
    <form method="post">
      <button name="decision" value="allow">Allow</button>
      <button name="decision" value="cancel">Cancel</button>
    </form>
  `);
}
