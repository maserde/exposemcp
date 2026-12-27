# Background of the engineering standards

Reasons, examples and history of [ENGINEERING.md](../../ENGINEERING.md). This file has no rules. If it differs from ENGINEERING.md, ENGINEERING.md is right. You do not need it to write code; read it before you change a standard.

## Reasons

| ID | Why |
|---|---|
| ENG-03 | Small mistakes in security code are easy to make and hard to notice. |
| ENG-20 | Many conditions decide about security, such as what the Hub may change on a Relay. A mistake in them must be easy to see in a review. |
| ENG-21 | The owner asked for one file. The standards were spread over fifteen documents and summarized in `AGENTS.md`; a reader had to combine them, and some old text was no longer true. Later, reasons, examples and history moved here, because every coding session loads ENGINEERING.md. |

**Risk of ENG-21 (Low):** a changed section does not show its old text, but the history and Git show it.

## Examples

### ENG-14

```ts
// modules/credentials/credentials-errors.ts
export const credentialErrors = {
  /** No credential has this ID. */
  credentialNotFound: (id: string): HttpProblem =>
    new HttpProblem(404, 'credential_not_found', `There is no credential with the ID "${id}".`),
};

// The logic
throw credentialErrors.credentialNotFound(id);
```

### ENG-20

```ts
// Not like this
if (
  current.managementLevel !== 'all' &&
  ((action !== 'add' && !urlEntrySchema.safeParse(raw).success) ||
    (writesEntry && isObject(newEntry) && Object.hasOwn(newEntry, 'command')))
) {

// Like this
const canManageCommands = current.managementLevel === 'all';
const isExistingEntryUrl = urlEntrySchema.safeParse(raw).success;
const touchesNonUrlEntry = action !== 'add' && !isExistingEntryUrl;
const writesCommand = isObject(newEntry) && Object.hasOwn(newEntry, 'command');
if (!canManageCommands && (touchesNonUrlEntry || writesCommand)) {
```

## History

The linked documents have the reasons, rejected alternatives and risks. Git has their original text. Each row means "Added" unless it says otherwise.

| Date | ID | Change |
|---|---|---|
| 2026-12-25 | ENG-01, ENG-02, ENG-03 | [principles](../requirements/2026-12-25-1837-engineering-principles.md) |
| 2026-12-25 | BE-30 | [REST API](../requirements/2026-12-25-1838-backend-rest-api.md) |
| 2026-12-25 | ENG-04 | [consistent names and shapes](../requirements/2026-12-25-1840-engineering-consistency.md) |
| 2026-12-25 | ENG-05 | [observability](../requirements/2026-12-25-1848-backend-observability.md) |
| 2026-12-25 | ENG-06, ENG-07, ENG-08 | [repository, tests and commits](../requirements/2026-12-25-1917-engineering-repository.md) |
| 2026-12-25 | ENG-09 | [code inspection](../requirements/2026-12-25-1953-engineering-code-inspection.md) |
| 2026-12-25 | ENG-10 | [formatter and linter](../requirements/2026-12-25-1956-engineering-formatter-and-linter.md) |
| 2026-12-26 | ENG-04, ENG-06 | Changed by BE-53: [no Launcher and no host runner](../requirements/2026-12-26-0106-backend-relay-on-host.md) |
| 2026-12-26 | ENG-11 | [project name](../requirements/2026-12-26-0330-engineering-project-name.md) |
| 2026-12-26 | ENG-12, ENG-13 | [code quality](../requirements/2026-12-26-1909-engineering-code-quality.md) |
| 2026-12-26 | ENG-14 | Added, and changed ENG-12: [errors and messages](../requirements/2026-12-26-1929-engineering-errors-and-messages.md) |
| 2026-12-26 | ENG-15, ENG-16 | [TypeScript conventions](../requirements/2026-12-26-2130-engineering-typescript-conventions.md) |
| 2026-12-26 | ENG-17 | Added, and changed ENG-04: [console](../requirements/2026-12-26-2330-engineering-console-name.md) |
| 2026-12-27 | ENG-18 | Added, and changed ENG-14: [project structure](../requirements/2026-12-27-0900-engineering-project-structure.md) |
| 2026-12-27 | ENG-19 | [import alias](../requirements/2026-12-27-0943-engineering-import-alias.md) |
| 2026-12-27 | ENG-20 | [readable conditions](../requirements/2026-12-27-1211-engineering-readable-conditions.md) |
| 2026-12-27 | ENG-21 | Added, with ENGINEERING.md. The glossary of ENG-04 also got "Uninstall" and "Remove" (BE-84) |
| 2026-12-27 | ENG-21 | Changed: reasons, examples and history moved to this file, and ENGINEERING.md rewritten in a compact style. No other rule changed |
| 2026-12-27 | ENG-10 | Changed: `npm run check` also checks the documents (links, decision IDs, superseded notes) |
