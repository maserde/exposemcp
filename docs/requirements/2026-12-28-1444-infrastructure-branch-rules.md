# Infrastructure: rules for the main branch

- **Date:** 2026-12-28 14:44 WIB
- **Scope:** How changes reach `main` on GitHub
- **Related:** [INF-09](2026-12-27-1443-infrastructure-ci-speed.md). Its checks must pass before a merge

## Decision

### INF-11. Changes reach `main` only through a pull request with passed checks

**Status:** Accepted

**Decision:** The GitHub ruleset "Protect main" applies to the default branch:
- Every change needs a pull request. Direct pushes are refused.
- These jobs must pass, and only results from GitHub Actions count: `Code checks and Relay build`, `Tests (part 1 of 3)`, `Tests (part 2 of 3)`, `Tests (part 3 of 3)` and `Hub image build (Intel and ARM)`.
- Each job in `check.yml` has a `name` that says what it checks, because pull requests show this name.
- No approval is needed, because the only maintainer cannot approve their own pull request.
- Only merge commits are allowed, no squash or rebase.
- Nobody can force push to `main` or delete it.
- Nobody can bypass the rules, including the owner.

Release tags are not affected.

**Why:** the checks stop broken code before it reaches `main`, also when an agent wrote it.

**Alternatives rejected:**
- **Direct pushes, with only force pushes and deletion blocked:** keeps local merges, but the checks run only after the code is on `main`.

**Risks:**
- **Medium:** the ruleset contains the names of the jobs. If a job or the number of test parts changes, change the ruleset too. Otherwise pull requests wait for a check that never runs.
- **Low:** a branch does not need the newest `main` before the merge, so two changes that pass alone can fail together. The checks on `main` show this after the merge.
- **Low:** when GitHub Actions does not work, nothing can be merged. In an emergency, the owner can turn off the ruleset in the repository settings.
