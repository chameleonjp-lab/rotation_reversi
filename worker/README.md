# Rotation Reversi: Cloudflare multiplayer

The same provider and hibernating Durable Object pattern as Liquid Reversi, with a separate Worker name and SQLite room namespace. It does not modify Liquid Reversi, require Supabase, or add a game clock to Rotation Reversi. No polling, peer traffic relays, or public lobby/listing.

- `POST /api/rooms`: JSON `{boardSize:6|8|10,rotationMode:"cw"|"ccw"|"alt",color:1|2}`, returns `{roomId,token,state}` (201).
- `POST /api/rooms/:id/join`: returns the guest's `{roomId,token,state}` (200); only one reservation can succeed. A reserved guest must connect within 20 seconds; the match is still waiting until both seats are connected. Room IDs use four ASCII digits starting at 1.
- `GET /api/rooms/:id/socket`: browser WebSocket upgrade; first message is `{type:"resume",token}`. Do not put the token in the URL or logs. Persist it per game/tab only as needed for resumption. Close code `4001` means another tab resumed the same seat; stop that tab's reconnect loop.
- Commands: `{type:"move",r,c,matchId,version}`, `{type:"rematch",matchId}`, `{type:"leave",matchId}`, `{type:"sync"}`. Rows and columns are zero-based. No speculative move should reach the public board until the server validates it.
- Replies: `{type:"state",state}` and `{type:"error",code}`. Room state status is waiting, active, finished, or closed; winner is null when unknown or absent, 0 for a draw, and 1/2 for black/white. Room states carry a monotonic version; each rematch has an opaque new matchId. Replay via the snapshot, not a duplicate local move. lastMove contains final coordinates r/c, originally placed coordinates placedR/placedC, stone player, and shiftDir (-1/0/1).
- During play, detected disconnection pauses play and gives a 20-second reconnect window. If the opponent stays disconnected past the deadline, the connected seat wins; both missing means no winner. Losing the underlying connection can take the platform time to detect. Active rooms expire after two hours without a move, waiting rooms after 15 minutes, results after 15 minutes. Explicit departure during play is a forfeit. Rematches after a normal finish require both players' votes.
- There is no server contact from offline modes. Room state retains only random seat credential hashes, not names, addresses, or scores. No repeated HTTP polling; idle sockets hibernate.

## Validate and release

`node --test tests/rules.test.mjs tests/room.test.mjs tests/gateway.test.mjs` checks rules against the checked-out browser source, mock durable storage/sockets, and the HTTP gateway. These tests are not a live Worker or iPhone verification. To test in an isolated Worker runtime, use the existing Cloudflare account tooling's local-only mode with local `ALLOWED_ORIGIN` and `ROTATION_ONLINE_ENABLED=1`. Do not point tests at the production endpoint.

`wrangler.toml` ships disabled (including worker preview and workers.dev routing). Before any public rollout, confirm the existing Cloudflare account, separate Worker name/SQLite binding, allowed Pages origin, intended route, allowed usage and spend, and independent-device smoke test. Only then configure the frontend endpoint and enable the intended Worker route. Do not modify the Liquid Reversi Worker/namespace or enable a new plan. Roll back by disabling the game endpoint and its Worker switch; offline modes are independent. No deployment was performed for this source change.

For a browser-level check using an already available Playwright installation:
`PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs CHROMIUM_EXECUTABLE=/absolute/path/to/chromium node tests/browser-cloud-room.mjs`.
With an ordinary project-local Playwright installation and managed browser, the two environment variables can be omitted. The bridge uses three isolated browser profiles, the real app transport/UI and the room protocol, a fake WebSocket/DO boundary, and no live network. It covers a delayed create while switching modes, device isolation, same-ID simultaneous join, copy denial, real moves, reload, and leave. This does not replace workerd/production verification.

Before exposing the Worker, document the account usage/cost ceiling and the expected request load; verify that excess traffic is rejected without unauthorized spend. A paid Workers plan's existing inclusion is not a guarantee of zero marginal costs. Keep Worker route disabled and frontend origin empty until this is confirmed. In this first version invite by the four-digit ID; it intentionally has no public open-room list.
