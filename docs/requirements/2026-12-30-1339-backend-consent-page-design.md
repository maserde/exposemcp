# Backend: design of the consent page

- **Date:** 2026-12-30 13:39 WIB
- **Scope:** Look of the browser pages that the Hub shows during a client login, and the files that they load
- **Related:** [BE-93](2026-12-29-1640-backend-login-providers.md), [BE-103](2026-12-30-1300-backend-no-client-approval.md)

## Decision

### BE-104. The consent page uses Tailwind from the jsDelivr CDN

**Status:** Accepted

**Decision:** The consent page and the refusal page get a modern, professional design, similar in quality to the consent page of Google. The styles come from the browser build of Tailwind (`@tailwindcss/browser`), loaded from `cdn.jsdelivr.net`.

**Rules:**
- One exact version, with an `integrity` hash (SHA-384). The browser refuses a changed file. A new version needs a new hash.
- The Content Security Policy allows only this script, with a new nonce for each page. Every other script stays blocked.
- `style-src` must be `'unsafe-inline'`, because Tailwind adds its styles to the page without a nonce. Everything else stays blocked, also images and connections.
- Without the CDN, the page stays readable and "Allow" and "Cancel" work. No information depends on a style or a script.
- The redirect address and the tools stay clearly visible (BE-103).
- The page follows the light or dark mode of the person's system by itself. There is no switch on the page.
- The consent page has two columns on a wide screen and one on a phone. The error pages use a narrow card.
- The page uses the name ExposeMCP. It does not copy a logo or the branding of another company.

**Why:** the owner wants a professional page without a build step for styles.

**Alternative rejected:** Tailwind compiled to a CSS file in the Hub. It needs no outside script, but it adds a development dependency and a command after each design change. It was recommended for security; the owner chose the CDN.

**Facts (checked on 2026-12-30 with version 4.3.5 in the built-in Chromium browser):** the styles work with this policy, a wrong hash blocks the file, and injected scripts and event handlers do not run. With a nonce for styles, the design does not work.

**Risks:**
- **Low:** the file is trusted as it was when its hash was saved. Its code was not reviewed.
- **Low:** the CDN sees the IP address of each person who opens the page, and the address of the Hub.
- **Low:** Tailwind says that this build is for development. The page loads about 290 KB before compression, once for each version.
