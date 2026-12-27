# Backend: Hub to Relay connection

- **Date:** 2026-12-25 18:26 WIB
- **Scope:** Transport and reliability of the Hub to Relay connection, MVP
- **Related:** BE-01, BE-26, BE-82

## Decisions

### BE-25. The Hub and Relay communicate over WebSocket through Cloudflare

**Status:** Accepted

**Decision:** Each Relay keeps one WebSocket connection to the Hub's public address. All traffic between the Hub and Relays goes through Cloudflare. A small message format of our own carries the MCP messages.

**The connection must support:**
- **Matching:** each call has its own ID, so many calls can run at the same time.
- **Streaming:** progress and partial results are forwarded as they arrive.
- **Cancellation:** a cancelled call is also cancelled on the Relay.
- **Reconnecting:** the Relay reconnects automatically, with a growing and slightly random delay. It then sends its current MCP and tool list again.
- **Heartbeat:** regular pings keep the connection open and detect a dead one, for example after a computer wakes up.

**Rules:**
- A call that is interrupted by a lost connection fails with a clear error. It is not retried automatically, because the tool may already have run.
- The Hub sends keep-alive data to the client during long calls, so Cloudflare does not end them.
- Message size and the number of open calls are limited, so one large result cannot block the others.
- A Relay on the same machine as the Hub also connects through Cloudflare, so there is only one way to connect.

**Why:** WebSocket works in both directions, works through Cloudflare Tunnel and is well supported in Node.js. The Hub must read every tool call anyway (BE-19).

**Alternatives rejected:**
- gRPC: not supported by Cloudflare Tunnel on public hostnames.
- A ready-made tunnel tool: an extra program per Relay, with its own login and access rules.
- SSE down and HTTP POST up: two channels to keep in sync.

**Consequences:**
- We build and test the reliability logic ourselves.
- Cloudflare must be connected before the first Relay can be paired.
- If Cloudflare is down, no Relay is reachable.
- Cloudflare ends the TLS encryption, so it can technically read this traffic.

## Facts and test results

**From the Cloudflare docs (checked 2026-12-25):** WebSocket is available on all plans. Cloudflare can close any WebSocket connection when it restarts its servers.

**Tested on 2026-12-25** with a temporary Cloudflare quick tunnel, `cloudflared` with HTTP/2, a dummy server and a dummy Relay on one Mac, and the `ws` library. The owner's own tunnel was not used.

| Test | Result |
|---|---|
| 30 calls at once, each streaming for 20 seconds | 30 of 30 correct and in order |
| Round trip | 107 ms median, 328 ms maximum |
| Cancellation | Reached the Relay in 92 ms, no progress after that |
| 1 MB and 10 MB results | 0.7 s and 3.3 s |
| Reconnect after a dropped connection | 0.7 s, the open call ended as lost, the next call worked |
| Idle WebSocket without pings | Closed by Cloudflare after 125 seconds, code 1006 |
| Idle WebSocket with a ping every 25 seconds | Still open after 150 seconds, when the test ended |
| HTTP request that sends nothing for 140 seconds | Failed after 125 seconds with error 524 |
| HTTP event stream with a keep-alive line every 20 seconds, 140 seconds long | Completed |

**Result:** the heartbeat and the keep-alive data are required, not optional. An interval of 20 to 25 seconds worked.

## Open items

| # | Item | Affects |
|---|---|---|
| 1 | Not tested here: sleep and wake, a connection that stays open for days, and login with key pairs | BE-25 |

## References

- Cloudflare: [WebSockets](https://developers.cloudflare.com/network/websockets/), [gRPC connections](https://developers.cloudflare.com/network/grpc-connections/), [Tunnels FAQ](https://developers.cloudflare.com/cloudflare-one/faq/cloudflare-tunnels-faq/), [connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)
