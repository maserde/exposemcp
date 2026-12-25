FROM node:24.24.0-alpine AS source
WORKDIR /app
COPY . .

# better-sqlite3 ships ready binaries, so no package needs to run an install script.
FROM source AS hub-build
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/hub && rm -rf packages/relay packages/dummy-mcp node_modules/cloudflare/src \
  && find node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

FROM source AS relay-build
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/relay && rm -rf packages/hub packages/dummy-mcp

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

# The Hub image also has cloudflared, because the official cloudflared image cannot wait for the setup (INF-01).
FROM base AS hub
COPY --from=cloudflare/cloudflared:2026.12.2 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
COPY --from=hub-build /app .
COPY --chmod=755 packages/hub/run-tunnel.sh /usr/local/bin/run-tunnel
RUN chmod +x packages/hub/src/cli/main.ts && ln -s /app/packages/hub/src/cli/main.ts /usr/local/bin/hub && install -d -o node -g node -m 700 /tunnel
USER node
CMD ["node", "packages/hub/src/main.ts"]
