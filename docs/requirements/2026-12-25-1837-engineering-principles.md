# Engineering principles

- **Date:** 2026-12-25 18:37 WIB
- **Scope:** All code in this project: Hub, Relay, host runner, CLI and frontend
- **Supersedes:** part of BE-26 in [2026-12-25-1828-backend-relay-identity.md](2026-12-25-1828-backend-relay-identity.md)
- **Superseded by:** none
- **Current rules:** [ENGINEERING.md](../../ENGINEERING.md) (ENG-21). This document keeps the original decision and its reasons, and is not changed anymore

## Decisions

### ENG-01. Keep code simple, small and readable

**Status:** Accepted

**Decision:** Code is as simple and small as possible, while it stays readable, reusable, maintainable and able to grow. Follow KISS and DRY.

**In practice:**
- **KISS:** choose the simplest solution that meets the current requirement. Do not add options, layers or abstractions for needs that do not exist yet.
- **DRY:** each rule or piece of knowledge has one place in the code. Look for existing code before writing new code.
- **Readable before short:** clear names and small functions with one purpose. Do not make code shorter if it becomes harder to understand.
- **When they conflict:** a little repeated code is better than a shared abstraction that makes both places harder to read. Code that only looks similar is not duplication.

### ENG-02. Look for an existing library or SDK first

**Status:** Accepted

**Decision:** Before building something, look for a library or SDK that solves the problem. Build it ourselves only when it is necessary.

**Order of choice:**
1. Code that already exists in this project
2. A feature built into Node.js or the framework
3. An official SDK from the vendor
4. A trusted library
5. Our own code, with the reason written in the decision record or pull request

**A library is trusted when (Accepted 2026-12-25):**
- It is actively maintained and widely used.
- It has no known serious security problem that is not fixed.
- Its licence fits this project.
- It solves a real part of the problem. A few simple lines do not need a library.

Check the current version and docs. Do not rely on memory. Pin versions with the lockfile.

### ENG-03. Never write our own security code

**Status:** Accepted

**Decision:** Security operations use trusted libraries. This covers encryption, hashing, signatures, tokens, random values, login, sessions and input validation.

**In practice:**
- Do not design our own cryptography or login protocol. Use a known standard through a library that supports it.
- If no trusted library fits, stop and ask the owner. Do not build one.
- Our own code only decides policy, such as which credential can use which tool.

**Why:** Small mistakes in security code are easy to make and hard to notice.

**Effect on earlier decisions:** BE-26 describes a signed random value. This must be built with a trusted library and a standard format, not with our own message format. The choice is short-lived signed tokens (JWT with EdDSA) through `jose`, which the current token verifier already uses.
