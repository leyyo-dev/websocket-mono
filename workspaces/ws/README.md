<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                           ░██                                     ░██                  ░██
                           ░██                                     ░██                  ░██
░██    ░██    ░██ ░███████ ░████████  ░███████  ░███████  ░███████ ░██    ░██░███████░████████
░██    ░██    ░██░██    ░██░██    ░██░██       ░██    ░██░██    ░██░██   ░██░██    ░██  ░██
 ░██  ░████  ░██ ░█████████░██    ░██ ░███████ ░██    ░██░██       ░███████ ░█████████  ░██
  ░██░██ ░██░██  ░██       ░███   ░██       ░██░██    ░██░██    ░██░██   ░██░██         ░██
   ░███   ░███    ░███████ ░██░█████  ░███████  ░███████  ░███████ ░██    ░██░███████    ░████

░██    ░██    ░██ ░███████
░██    ░██    ░██░██
 ░██  ░████  ░██  ░███████
  ░██░██ ░██░██         ░██
   ░███   ░███    ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 websocket
🟩 ws-lib
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental — 0.x, no stability promise yet.

# @leyyo/websocket-ws

The ws library serves the message handlers of `@leyyo/websocket`, on the port of the HTTP server.

```ts
NodeHttpProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach();
```

Messages are JSON text frames: `{ "type": "orders.create", "id": "7", "data": { ... } }`; the
answer carries `replyTo`, an error is of type `error`. The ws library's `server`, `port`, `host`,
`noServer`, `path`, `maxPayload` and `clientTracking` are Leyyo's and overridden. `WebSocket` and `WebSocketServer`
are re-exported, so applications never install ws themselves.

The path (context path included, `/orders-api/ws`) and each `@OnMessage` type (in `method`) are
reported on the hub as call endpoints of `@leyyo/core` by `@leyyo/websocket`, with tech `ws`
(`library` of the provider), role `server`; metadata only.
