# Todo

## Workspaces

- [1][nth] Add `@leyyo/websocket-uws` (npm > uWebSockets.js); it is not on npm and opens its own
  server, so it cannot share the port of the `http-server` provider.
- [2][acc] Add `@leyyo/websocket-aws` (API Gateway WebSocket APIs); connections live in the
  gateway, the function only sees messages.

## Later

- [3][low] Socket.IO long polling: needs the HTTP provider to hand on the raw requests of its path
  too.
- [4][low] Answer an unknown message type (`MessageNotFoundError`) in the connection's language:
  it runs no handler, so no middleware sets the language and it is in the default one. The errors
  of a handler are in the language its middleware set (`@CallerLanguage` reads the upgrade
  request; suite [1.10], 2026-11-13).
- [10][low] Swap the token on an open connection: today the credential of the upgrade request is
  verified for each message (2026-11-13), so a client with a new token connects again; a message
  that replaces it for the connection (the `CALL_REQUEST` its messages carry) would keep it open.
- [6][low] GraphQL subscriptions (leyyo/graphql-mono) on this area.
- [7][low] `@leyyo/scheduler-ws` (live progress) on this area.
- [8][low] `leyyo generate ws-controller` in leyyo/cli-mono (the `ws` kind of its "later" list).
- [9][low] A message contract shared with front ends (`@WsApi`, like `@HttpApi`) in a types
  package.
