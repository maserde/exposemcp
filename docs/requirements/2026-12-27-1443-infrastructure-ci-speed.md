# Infrastructure: fast and reliable checks and releases

- **Date:** 2026-12-27 14:43 WIB
- **Scope:** How GitHub Actions runs the checks and a release, and how much memory the tests need
- **Related:** [INF-08](2026-12-26-0600-infrastructure-release.md). A release still runs all checks before it publishes something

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

**Why:** a problem that is found before the tag needs no new version and no moved tag. The first release run of 0.5.0 failed after the tag was set, because of a test that could only fail on Linux.

**Measured before the change:**
- The release of 0.5.0 took 391 seconds, of which the tests took 164 and the image took 69. The slowest test file took 136, and a run cannot be faster than its slowest file.
- The `hub` command starts in 190 ms, and in 138 ms with the compile cache.
- One encrypted export or restore needs about 330 MB, and two of these buffers are the maximum in one process. A test process with exports needs up to 850 MB. With little free memory, Linux stops test processes without an error message.

**Alternatives rejected:**
- **No tests in a release, because the commit was tested on `main`:** faster, but a tag can also point to a commit that was never tested. It would also change INF-08.
- **A lower work factor for `age`:** needs less memory, but makes guessing the password of a backup cheaper.
- **A separate ARM machine for the image:** needs a second build and a step that joins both images. It is not necessary without the emulated installation.

**Risks:**
- **Low:** a new library with native code for only one platform would break the image of the other platform. The build does not show this, so check it when such a library is added.
- **Low:** the parts become uneven when one test file grows. Split a file that takes much longer than the others.
