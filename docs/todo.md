# Todo

## Workspaces

- @leyyo/websocket-ws - npm > ws
- @leyyo/websocket-socketio - npm > socket.io (websocket transport only)
- @leyyo/websocket-uws - npm > uWebSockets.js @later; it is not on npm and opens its own server,
  so it cannot share the port of the `http-server` provider
- @leyyo/websocket-aws - API Gateway WebSocket APIs @later; connections live in the gateway, the
  function only sees messages

## Later

- Sending across pods: `wsServer.toRoom` and `broadcast` reach only this pod's connections; a
  broker (leyyo/broker-mono) carries them to the others.
- Socket.IO long polling: needs the HTTP provider to hand on the raw requests of its path too.
- Error texts in the connection's language (`localizeErrorReply` of HTTP has no WebSocket twin
  yet); the answers are in the default language.
- `@Authenticate` and the other `ws` middleware of leyyo/caller-mono, once they take `ws` calls.
- GraphQL subscriptions (leyyo/graphql-mono) and `@leyyo/scheduler-ws` (live progress) on this
  area.
- `leyyo generate ws-controller` in leyyo/cli-mono (the `ws` kind of its "later" list).
- A message contract shared with front ends (`@WsApi`, like `@HttpApi`) in a types package.
