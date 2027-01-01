import { randomBytes } from 'node:crypto';
import { PAGE_NONCE_BYTES, TAILWIND_SCRIPT } from './oauth-constants.ts';

export interface ConsentTools {
  names: string[];
  followsGroup?: boolean;
  /** Says why the list is empty. */
  emptyMessage: string;
}

interface ConsentDetails {
  email: string;
  clientName: string;
  clientId: string;
  redirect: string;
  mcp: string;
  isGroup?: boolean;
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

const mutedText = 'text-slate-600 dark:text-slate-300';

const focusOutline =
  'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal-600 dark:focus-visible:outline-teal-300';

const buttonShape = `min-h-11 cursor-pointer rounded-full px-7 text-base font-semibold ${focusOutline}`;

const cancelColors = 'border border-slate-400 hover:bg-slate-100 dark:border-slate-500 dark:hover:bg-slate-800';

const allowColors =
  'bg-teal-800 text-white hover:bg-teal-900 dark:bg-teal-300 dark:text-slate-950 dark:hover:bg-teal-200';

/** The consent page has two columns. An error page has only a few lines, so its card is narrow. */
const cardWidths = { consent: 'sm:max-w-4xl', error: 'sm:max-w-md' } as const;

/** Applies the same design and browser protections to all authorization pages. They stay usable without the styles. */
function browserPage(content: string, cardWidth: string): BrowserPage {
  const nonce = randomBytes(PAGE_NONCE_BYTES).toString('base64url');

  // Tailwind adds its styles without a nonce, so styles must be 'unsafe-inline' (BE-104).
  // No form-action: browsers also apply it to the redirect back to the client.
  const headers = {
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`,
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
    <meta name="color-scheme" content="light dark">
    <title>ExposeMCP</title>
    <script nonce="${nonce}" src="${TAILWIND_SCRIPT.url}" integrity="${TAILWIND_SCRIPT.integrity}" crossorigin="anonymous"></script>
  </head>
  <body class="min-h-dvh bg-slate-100 text-slate-900 antialiased sm:grid sm:place-items-center sm:p-6 dark:bg-slate-950 dark:text-slate-100">
    <main class="min-h-dvh w-full bg-white p-6 wrap-anywhere sm:min-h-0 ${cardWidth} sm:rounded-3xl sm:p-10 dark:bg-slate-900">
      <p class="mb-8 text-sm font-semibold text-teal-800 dark:text-teal-300">ExposeMCP</p>
      ${content}
    </main>
  </body>
</html>`;

  return { headers, html };
}

/** Shows which account is used, because a person can have several. */
function signedInAs(email: string): string {
  return `<p class="mt-4 ${mutedText}">Signed in as <strong class="block font-semibold text-slate-900 dark:text-slate-100">${consentText(email)}</strong></p>`;
}

/** Shows only a safe public error, never the provider exception. The email is known only when a connection is refused. */
export function errorPage(message: string, email?: string): BrowserPage {
  const title = email === undefined ? 'Authorization failed' : 'This app cannot connect';
  const identity = email === undefined ? '' : signedInAs(email);

  return browserPage(
    `
      <h1 class="text-3xl leading-tight font-semibold">${title}</h1>
      ${identity}
      <p class="mt-6">${escapeHtml(message)}</p>
  `,
    cardWidths.error,
  );
}

/** Shows the number of tools and their names in a box with its own scroll, so the buttons stay in reach. */
function toolList({ names, emptyMessage }: ConsentTools): string {
  if (names.length === 0) {
    return `<h2 class="mt-6 font-semibold">Tools</h2>
          <p class="mt-1 ${mutedText}">${escapeHtml(emptyMessage)}</p>`;
  }

  const count = names.length === 1 ? '1 tool' : `${names.length} tools`;
  const items = names.map((name) => `<li>${consentText(name)}</li>`).join('\n            ');

  // The tool names come from a private MCP, so each one is escaped like the other values on this page.
  return `<h2 class="mt-6 font-semibold">It can use ${count}</h2>
          <ul class="mt-2 max-h-44 overflow-y-auto rounded-lg border border-slate-300 px-4 py-2 leading-7 dark:border-slate-600 ${focusOutline}" tabindex="0" aria-label="Tools">
            ${items}
          </ul>`;
}

/** Shows the address that receives the login code, because the app can choose any name. */
function redirectCheck(redirect: string, appName: string): string {
  return `<h2 class="font-semibold">Check where your access goes</h2>
          <p class="mt-2 rounded-lg bg-slate-100 px-4 py-3 font-semibold dark:bg-slate-800"><bdi>${consentText(redirect)}</bdi></p>
          <p class="mt-2 text-sm text-amber-800 dark:text-amber-300">The app chose the name “<bdi>${appName}</bdi>” itself. It is not verified. Allow it only if you know this address and started this connection.</p>`;
}

/** Distinguishes the unverified app name from the client and resource addresses. */
export function consentPage(details: ConsentDetails): BrowserPage {
  const appName = consentText(details.clientName);
  const kind = details.isGroup ? 'the group of MCPs ' : '';
  const changes = details.tools.followsGroup ? '<p>This app follows later changes to the group.</p>' : '';
  const hostname = URL.parse(details.clientId)?.hostname;
  const clientHost = hostname ? `<p>Client host: ${escapeHtml(hostname)}</p>` : '';

  return browserPage(
    `
      <div class="grid gap-8 md:grid-cols-[5fr_6fr] md:gap-12">
        <div>
          <h1 class="text-3xl leading-tight font-semibold text-balance"><bdi>${appName}</bdi> wants to use ${kind}${escapeHtml(details.mcp)}</h1>
          ${changes}
          ${signedInAs(details.email)}
        </div>
        <div>
          ${redirectCheck(details.redirect, appName)}
          ${toolList(details.tools)}
          <div class="mt-6 text-sm ${mutedText}">
            ${clientHost}
            <p>MCP address: ${consentText(details.resource)}</p>
          </div>
          <form method="post" class="mt-8 flex flex-wrap justify-end gap-3">
            <button name="decision" value="cancel" class="${buttonShape} ${cancelColors}">Cancel</button>
            <button name="decision" value="allow" class="${buttonShape} ${allowColors}">Allow</button>
          </form>
        </div>
      </div>
  `,
    cardWidths.consent,
  );
}
