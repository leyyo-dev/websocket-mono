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

# @leyyo/websocket-ws

The ws library serves the message handlers of `@leyyo/websocket`, on the port of the HTTP server.

```ts
NodeHttpProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach();
```

Messages are JSON text frames: `{ "type": "orders.create", "id": "7", "data": { ... } }`; the
answer carries `replyTo`, an error is of type `error`. The ws library's `server`, `port`, `host`,
`noServer`, `path` and `maxPayload` are Leyyo's and overridden. `WebSocket` and `WebSocketServer`
are re-exported, so applications never install ws themselves.

The path (context path included, `/orders-api/ws`) is reported on the hub as a call endpoint of
`@leyyo/core` (`websocket.endpoint-declared`, tech `ws`, role `server`), and as observed with the
first connection; metadata only.
