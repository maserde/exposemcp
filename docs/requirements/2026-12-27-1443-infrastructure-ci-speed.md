# Infrastructure: fast and reliable checks and releases

- **Date:** 2026-12-27 14:43 WIB
- **Scope:** How GitHub Actions runs the checks and a release, and how much memory the tests need
- **Supersedes:** none. INF-08 ([2026-12-26-0600-infrastructure-release.md](2026-12-26-0600-infrastructure-release.md)) stays true: a release still runs all checks before it publishes something
- **Superseded by:** none

## Facts

| Measured | Result |
|---|---|
| Release of 0.5.0 | 391 seconds, of which the tests took 164 |
| Slowest test file | `commands.test.ts` with 136 seconds. A run cannot be faster than its slowest file |
| Image for Intel and ARM | 69 seconds, because the installation of the packages for ARM was emulated |
| Start of the `hub` command | 190 ms, and 138 ms when Node.js keeps the compiled code |
| Memory of one encrypted export or restore | About 330 MB. It does not grow with more exports: two of these buffers are the maximum in one process |
| Memory of one test process with exports | Up to 850 MB |

The first release run of 0.5.0 failed after the tag was set, because of a test that could only fail on Linux. A complete test run in Docker on a computer with little free memory lost test files without an error message, because Linux stopped the processes.

## Decision

### INF-09. The checks run in parallel, and problems are found before the tag

**Status:** Accepted

**Decision:**
- **Parallel tests:** the test files are divided over three jobs. The types, the lint rules and the Relay build are a fourth job. A failure in one part does not stop the others.
- **Compiled code is kept:** the tests start the CLI many times, so they use the compile cache of Node.js.
- **Both platforms in every check:** the image is built for Intel and ARM in the checks too, not only in a release.
- **No emulated installation:** the packages for the image are installed on the platform of the builder. This is safe only while every library with native code contains the files for all platforms, as `better-sqlite3` does.
- **Early version check:** a release compares the versions while the checks run. Nothing is published before both have passed.
- **A failed release can be repeated:** the last job also works when the GitHub release exists already. Every job has a time limit.
- **Memory:** `make test-linux` runs one test file at a time. The memory for the password protection of the `age` format is not reduced.

**Why:** the time was in one step and one file, so parallel jobs help only together with a smaller file. A problem that is found before the tag needs no new version and no moved tag.

**Rejected alternatives:**
- **No tests in a release, because the commit was tested on `main`:** faster, but a tag can also point to a commit that was never tested. It would also change INF-08.
- **A lower work factor for `age`:** needs less memory, but makes guessing the password of a backup cheaper.
- **A separate ARM machine for the image:** needs a second build and a step that joins both images. Without the emulated installation, this is not necessary.

**Risks:**
- **Low:** a new library with native code for only one platform would break the image of the other platform. The build does not show this, so check it when such a library is added.
- **Low:** the parts become uneven when one test file grows. Split a file that takes much longer than the others.
