#!/bin/sh
# Waits until the Hub has saved the tunnel token, and then starts the Cloudflare Tunnel.
TOKEN_FILE=/tunnel/token

if [ ! -s "$TOKEN_FILE" ]; then
  echo "Waiting for setup. The Hub has no Cloudflare Tunnel yet."
  while [ ! -s "$TOKEN_FILE" ]; do sleep 2; done
fi
exec cloudflared tunnel --no-autoupdate run --token-file "$TOKEN_FILE"
