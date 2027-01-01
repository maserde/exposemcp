# The console is one HTML file, the same for every platform (FE-03).
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine AS console
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts --workspace @exposemcp/console && npm run build -w @exposemcp/console

# This stage runs on the platform of the builder, also for an image for another platform. That is faster, and safe,
# because the only library with native code (better-sqlite3) contains the files for all platforms.
FROM --platform=$BUILDPLATFORM node:24.24.0-alpine AS build
WORKDIR /app
COPY . .

# better-sqlite3 ships ready binaries, so no package needs to run an install script.
RUN npm ci --omit=dev --ignore-scripts --workspace @exposemcp/hub && rm -rf packages/relay packages/dummy-mcp packages/console node_modules/cloudflare/src \
  && find node_modules \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete

# The image also has cloudflared, because the official cloudflared image cannot wait for the setup (INF-01).
FROM node:24.24.0-alpine
ARG VERSION=dev
LABEL org.opencontainers.image.source="https://github.com/maserde/exposemcp" \
      org.opencontainers.image.description="Self-hosted gateway for private MCP servers" \
      org.opencontainers.image.licenses="MIT AND Apache-2.0" \
      org.opencontainers.image.version="${VERSION}"
ENV NODE_ENV=production
WORKDIR /app
RUN install -d -o node -g node -m 700 /data /tunnel
VOLUME /data
COPY --from=cloudflare/cloudflared:2026.12.2 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
# Use the license from the same upstream release as the cloudflared binary.
ADD --checksum=sha256:58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd https://raw.githubusercontent.com/cloudflare/cloudflared/2026.12.2/LICENSE /usr/share/licenses/cloudflared/LICENSE
COPY --from=build /app .
COPY --from=console /app/packages/console/dist/hub packages/console/dist/hub
COPY LICENSE /usr/share/licenses/exposemcp/LICENSE
COPY --chmod=755 packages/hub/run-tunnel.sh /usr/local/bin/run-tunnel
RUN chmod a+r /usr/share/licenses/cloudflared/LICENSE \
  && chmod +x packages/hub/src/cli/main.ts && ln -s /app/packages/hub/src/cli/main.ts /usr/local/bin/hub
USER node
CMD ["node", "packages/hub/src/main.ts"]
