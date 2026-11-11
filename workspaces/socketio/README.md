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

                              ░██                  ░██   ░██
                              ░██                  ░██
 ░███████  ░███████  ░███████ ░██    ░██░███████░████████░██ ░███████
░██       ░██    ░██░██    ░██░██   ░██░██    ░██  ░██   ░██░██    ░██
 ░███████ ░██    ░██░██       ░███████ ░█████████  ░██   ░██░██    ░██
       ░██░██    ░██░██    ░██░██   ░██░██         ░██   ░██░██    ░██
 ░███████  ░███████  ░███████ ░██    ░██░███████    ░████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/websocket-socketio

Socket.IO serves the message handlers of `@leyyo/websocket`, on the port of the HTTP server.

```ts
NodeHttpProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
SocketIoProvider.create().socketIo({ pingTimeout: 20_000 }).ws({ path: '/ws' }).attach();
```

An event is a message: its name the type, its first argument the data, its acknowledgement the
answer (`{ data }` or `{ error }`). Only the websocket transport is served; Socket.IO's `path`,
`transports`, `maxHttpBufferSize`, `cors`, `pingInterval`, `allowRequest` and `serveClient` are
Leyyo's and overridden. `Server` is re-exported, so applications never install Socket.IO themselves.

The path (context path included, `/orders-api/ws`) is reported on the hub as a call endpoint of
`@leyyo/core` (`websocket.endpoint-declared`, tech `socket.io`, role `server`), and as observed
with the first connection; metadata only.
