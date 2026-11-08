# Todo

## Workspaces

- [1][nth] Add `@leyyo/websocket-uws` (npm > uWebSockets.js); it is not on npm and opens its own
  server, so it cannot share the port of the `http-server` provider.
- [2][acc] Add `@leyyo/websocket-aws` (API Gateway WebSocket APIs); connections live in the
  gateway, the function only sees messages.

## Later

- [3][low] Socket.IO long polling: needs the HTTP provider to hand on the raw requests of its path
  too.
- [4][low] Error texts in the connection's language (`localizeErrorReply` of HTTP has no WebSocket
  twin yet); the answers are in the default language.
- [5][low] `@Authenticate` and the other `ws` middleware of leyyo/caller-mono, once they take `ws`
  calls.
- [6][low] GraphQL subscriptions (leyyo/graphql-mono) on this area.
- [7][low] `@leyyo/scheduler-ws` (live progress) on this area.
- [8][low] `leyyo generate ws-controller` in leyyo/cli-mono (the `ws` kind of its "later" list).
- [9][low] A message contract shared with front ends (`@WsApi`, like `@HttpApi`) in a types
  package.
