# Todo

## Workspaces

- [1][nth] Add `@leyyo/websocket-uws` (npm > uWebSockets.js); it is not on npm and opens its own
  server, so it cannot share the port of the `http-server` provider.
- [2][acc] Add `@leyyo/websocket-aws` (API Gateway WebSocket APIs); connections live in the
  gateway, the function only sees messages.

## Later

- [3][low] Socket.IO long polling: needs the HTTP provider to hand on the raw requests of its path
  too.
- [8][low] `leyyo generate ws-controller` in leyyo/cli-mono (the `ws` kind of its "later" list).
- [9][low] A message contract shared with front ends (`@WsApi`, like `@HttpApi`) in a types
  package.

## From the notes (user, 2026-11-17)

- [11][low] Make the test `[3.3.2]` stable; it fails now and then (deep audit, stage 7).

## Docs out of date (user, 2026-11-17)

Found while writing `docs/use-cases.md`; the code is right, the docs follow it.

- [12][mid] `docs/design.md` writes `pubSubRelay()` once (the export is `pubsubRelay()`) and its
  package table leaves out `@leyyo/websocket-pubsub`.
