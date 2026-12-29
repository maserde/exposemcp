# Release process

The Hub and the Relay always have the same version. A Git tag starts the release, and GitHub Actions builds and publishes both parts.

## Checks for every change

The workflow `check.yml` runs three kinds of jobs:

1. Types, formatting, lint rules and the build of the Relay
2. All tests in three parallel parts, with PostgreSQL
3. The image for `linux/amd64` and `linux/arm64`, without publishing it

## Release a version

### 1. Set the version

```bash
make version VERSION=1.2.3
```

This changes all packages, `compose.yml`, the README and the manual. Commit the change on a branch, open a pull request and merge it. Nobody can push to `main` directly.

### 2. Wait for the checks

They must pass on GitHub for the merge commit in `main`. Then update your local `main`.

### 3. Publish

```bash
make release
```

The command checks the branch, open changes, the tag and the result on GitHub. After you type `yes`, it pushes the tag `v1.2.3`.

> [!WARNING]
> A published npm version cannot be replaced.

## What the release workflow does

```mermaid
flowchart LR
    T[Tag v1.2.3] --> C[Checks]
    T --> V[Compare the versions]
    C --> I[Publish the image]
    V --> I
    I --> N[Publish the Relay on npm]
    N --> G[GitHub release with compose.yml]
```

- The tag, all packages and `compose.yml` must have the same version. Otherwise the release stops.
- npm accepts the package through trusted publishing, so no npm token is saved on GitHub.
- A failed release can run again. It skips a version that is already on npm.
- The image has only a version tag. There is no `latest` tag.

## License

ExposeMCP uses the MIT license. The image also contains `cloudflared`, which uses the Apache 2.0 license.
