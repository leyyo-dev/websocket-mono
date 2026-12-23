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

🟩 leyyo
🟩 websocket
🟩 socket-io
🟩 provider
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/websocket-socketio

Socket.IO serves the message handlers of `@leyyo/websocket`, on the port of the HTTP server.

```ts
NodeHttpProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();
SocketIoProvider.create().socketIo({ pingTimeout: 20_000 }).ws({ path: '/ws' }).attach();
```

An event is a message: its name the type, its first argument the data, its acknowledgement the
answer (`{ data }` or `{ error }`). Socket.IO's `path`, `maxHttpBufferSize`, `cors`,
`pingInterval`, `allowRequest` and `serveClient` are Leyyo's and overridden. `Server` is
re-exported, so applications never install Socket.IO themselves.

## Long polling

The websocket transport alone is served unless the setup asks for long polling too, for clients
behind a proxy that cuts WebSocket upgrades:

```ts
SocketIoProvider.create()
  .socketIo({ transports: ['polling', 'websocket'] })
  .ws({ path: '/ws', allowedOrigins: ['https://app.example.com'] })
  .attach();
```

The plain requests of the ws path and below (`/orders-api/ws/?EIO=4&transport=polling`) come
through the HTTP server provider (`addRawPath` of `@leyyo/server`, on its providers on
`node:http`), behind what an upgrade passes:

- The origin check (`allowedOrigins`, else the same origin) on every request, also one that
  carries the session id of an open connection; a refused one is answered 403. A browser of an
  allowed origin gets the CORS headers it needs to read the answers (`Access-Control-Allow-Origin`
  with its origin, credentials allowed) and its preflight answered; `cors` of Socket.IO stays
  unused.
- The security of the `@OnConnect` handlers on the request that opens the connection: a refusal
  is its HTTP answer (401 with its challenge, the error body), as for an upgrade. The polls and
  posts of an open connection carry its session id and are not authorized again, and neither is
  its upgrade to websocket.
- The limits: a body past `maxPayloadBytes` is answered 413, `pingIntervalMs` is the heartbeat,
  and the messages no poll has taken yet count against `maxBufferedBytes` (a client that stopped
  polling is disconnected).

It is opt-in for a reason: the requests of one polling connection must reach the same pod, so
several pods need sticky sessions at the load balancer (the websocket transport needs none). A
setup that asks for it on an HTTP server that hands no raw requests on (a function platform, an
`@leyyo/server` before raw paths) fails at start with
`leyyo.websocket.socket-io.polling-unsupported`; a transport other than `polling` and `websocket`
with `leyyo.websocket.socket-io.invalid-transports` (websocket-t212 to websocket-t219).

The path (context path included, `/orders-api/ws`) and each `@OnMessage` type (in `method`) are
reported on the hub as call endpoints of `@leyyo/core` by `@leyyo/websocket`, with tech `socket.io`
(`library` of the provider), role `server`; metadata only.
