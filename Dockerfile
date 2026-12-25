FROM node:24.24.0-alpine AS build
WORKDIR /app
COPY . .

# better-sqlite3 ships ready binaries, so no package needs to run an install script.
RUN npm ci --omit=dev --ignore-scripts --workspace @mcp-platform/hub && rm -rf packages/relay packages/dummy-mcp node_modules/cloudflare/src \
  && find node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

# The image also has cloudflared, because the official cloudflared image cannot wait for the setup (INF-01).
FROM node:24.24.0-alpine
ENV NODE_ENV=production
WORKDIR /app
RUN install -d -o node -g node -m 700 /data /tunnel
VOLUME /data
COPY --from=cloudflare/cloudflared:2026.12.2 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
COPY --from=build /app .
COPY --chmod=755 packages/hub/run-tunnel.sh /usr/local/bin/run-tunnel
RUN chmod +x packages/hub/src/cli/main.ts && ln -s /app/packages/hub/src/cli/main.ts /usr/local/bin/hub
USER node
CMD ["node", "packages/hub/src/main.ts"]
