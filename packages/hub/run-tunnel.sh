#!/bin/sh
# Starts the Cloudflare Tunnel when the Hub has saved a token, and starts it again when the token changes.
TOKEN_FILE=/tunnel/token
trap 'kill "$TUNNEL" 2>/dev/null; wait "$TUNNEL"; exit 0' TERM INT

if [ ! -s "$TOKEN_FILE" ]; then
  echo "Waiting for setup. The Hub has no Cloudflare Tunnel yet."
  while [ ! -s "$TOKEN_FILE" ]; do sleep 2; done
fi
while true; do
  STARTED_WITH=$(sha256sum "$TOKEN_FILE")
  cloudflared tunnel --no-autoupdate run --token-file "$TOKEN_FILE" &
  TUNNEL=$!
  while kill -0 "$TUNNEL" 2>/dev/null && [ "$(sha256sum "$TOKEN_FILE")" = "$STARTED_WITH" ]; do sleep 2; done
  if ! kill -0 "$TUNNEL" 2>/dev/null; then
    # Docker starts the container again, and its log shows the reason.
    wait "$TUNNEL"
    exit $?
  fi
  echo "The token has changed. Starting the tunnel again."
  kill "$TUNNEL"
  wait "$TUNNEL"
done
