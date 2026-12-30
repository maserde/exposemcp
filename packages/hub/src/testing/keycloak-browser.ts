import assert from 'node:assert/strict';
import type { KeycloakRealm } from './keycloak-realm.ts';

const maxBrowserSteps = 10;

const browserTimeoutMs = 5000;

interface LoginForm {
  action: URL;
  fields: URLSearchParams;
}

/** Reads quoted attributes emitted by the default Keycloak theme. */
function attributes(tag: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const match of tag.matchAll(/\s([\w-]+)\s*=\s*(["'])(.*?)\2/gs)) {
    const value = match[3]!.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&');
    values.set(match[1]!.toLowerCase(), value);
  }

  return values;
}

/** Copies the hidden inputs of the password form, not those of other actions on the page. */
function loginForm(html: string, address: URL): LoginForm {
  for (const match of html.matchAll(/<form\b([^>]*)>(.*?)<\/form>/gis)) {
    const form = attributes(match[1]!);
    if (form.get('id') !== 'kc-form-login') {
      continue;
    }

    const action = form.get('action');
    assert.ok(action, 'Missing Keycloak login action');

    const fields = new URLSearchParams();
    for (const input of match[2]!.matchAll(/<input\b[^>]*>/gi)) {
      const field = attributes(input[0]);
      const name = field.get('name');
      if (name && field.get('type') === 'hidden') {
        fields.append(name, field.get('value') ?? '');
      }
    }

    return { action: new URL(action, address), fields };
  }

  assert.fail('Expected the Keycloak password form');
}

/** Keeps provider cookies across logins but never sends them to the Hub. */
export class KeycloakBrowser {
  private readonly cookies = new Map<string, string>();
  private readonly origin: string;
  private readonly hubOrigin: string;
  forms = 0;

  /** Pins both destinations independently of the redirects returned by the server. */
  constructor(publicUrl: string) {
    this.origin = new URL(process.env.TEST_KEYCLOAK_URL!).origin;
    this.hubOrigin = new URL(publicUrl).origin;
  }

  /** Applies replacements and expirations within this single-realm browser. */
  private storeCookies(headers: Headers): void {
    for (const header of headers.getSetCookie()) {
      const pair = header.split(';')[0]!;
      const name = pair.slice(0, pair.indexOf('='));
      const expires = /;\s*Expires=([^;]+)/i.exec(header)?.[1];
      if (/;\s*Max-Age=0(?:;|$)/i.test(header) || (expires && Date.parse(expires) <= Date.now())) {
        this.cookies.delete(name);
        continue;
      }

      this.cookies.set(name, pair);
    }
  }

  /** Follows provider redirects, submitting at most one password form per sign-in. */
  async follow(target: string, person?: KeycloakRealm): Promise<URL> {
    let address = new URL(target);
    let body: URLSearchParams | undefined;
    let submitted = false;

    for (let step = 0; step < maxBrowserSteps; step++) {
      assert.equal(address.origin, this.origin);

      const response = await fetch(address, {
        method: body ? 'POST' : 'GET',
        headers: { cookie: [...this.cookies.values()].join('; ') },
        redirect: 'manual',
        signal: AbortSignal.timeout(browserTimeoutMs),
        body,
      });

      this.storeCookies(response.headers);

      const location = response.headers.get('location');
      if (location) {
        assert.ok(response.status === 302 || response.status === 303);
        address = new URL(location, address);
        if (address.origin === this.hubOrigin) {
          assert.equal(address.pathname, person ? '/auth/callback' : '/');
          assert.ok(!person || address.searchParams.has('code'), 'Missing authorization code');
          return address;
        }

        body = undefined;
        continue;
      }

      assert.equal(response.status, 200);
      assert.ok(person && !submitted, 'Unexpected Keycloak page');

      const form = loginForm(await response.text(), address);
      address = form.action;
      body = form.fields;
      body.set('username', person.email);
      body.set('password', person.password);

      submitted = true;
      this.forms++;
    }

    assert.fail('Too many Keycloak browser steps');
  }
}
