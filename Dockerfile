FROM node:24.24.0-alpine AS source
WORKDIR /app
COPY . .

# better-sqlite3 ships ready binaries, so no package needs to run an install script.
FROM source AS hub-build
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/hub && rm -rf packages/relay packages/launcher packages/dummy-mcp node_modules/cloudflare/src \
  && find node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

FROM source AS relay-build
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/relay && rm -rf packages/hub packages/launcher packages/dummy-mcp

FROM source AS launcher-build
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/launcher && rm -rf packages/hub packages/relay packages/dummy-mcp

# The network guard of one MCP (BE-40).
FROM alpine:3.23 AS mcp-guard
RUN apk add --no-cache iptables ip6tables
COPY --chmod=755 packages/launcher/images/guard.sh /usr/local/bin/guard
CMD ["guard"]

# Runs the MCPs that use npx or uvx (BE-36). It uses Debian, because many Python packages have no build for Alpine.
FROM node:24.24.0-trixie-slim AS mcp-runner
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git python3 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.10.12 /uv /uvx /usr/local/bin/
# A new cache volume gets the owner of this folder.
RUN install -d -o node -g node /cache
# Without retries, npx uses its cache at once when there is no internet. The Relay starts a failed MCP again anyway.
ENV HOME=/cache NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FETCH_RETRIES=0 UV_PYTHON_PREFERENCE=only-system
USER node

FROM node:24.24.0-alpine AS base
ENV NODE_ENV=production
WORKDIR /app
RUN install -d -o node -g node -m 700 /data
VOLUME /data

FROM base AS relay
COPY --from=relay-build /app .
RUN chmod +x packages/relay/src/cli/main.ts && ln -s /app/packages/relay/src/cli/main.ts /usr/local/bin/relay
USER node
CMD ["node", "packages/relay/src/main.ts"]

# Root, because only root can use the Docker socket. It has no other rights (see compose.relay.yml).
FROM base AS launcher
COPY --from=launcher-build /app .
# Without extra rights, root can only write to folders that it owns.
RUN chown root:root /data && install -d /launcher
CMD ["node", "packages/launcher/src/main.ts"]

# The Hub image also has cloudflared, because the official cloudflared image cannot wait for the setup (INF-01).
FROM base AS hub
COPY --from=cloudflare/cloudflared:2026.12.2 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
COPY --from=hub-build /app .
COPY --chmod=755 packages/hub/run-tunnel.sh /usr/local/bin/run-tunnel
RUN chmod +x packages/hub/src/cli/main.ts && ln -s /app/packages/hub/src/cli/main.ts /usr/local/bin/hub && install -d -o node -g node -m 700 /tunnel
USER node
CMD ["node", "packages/hub/src/main.ts"]
