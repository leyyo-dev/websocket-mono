# Design

The WebSocket server of the Leyyo platform: the `ws` area of the leyyo `prv` rules, its base
package and its providers. Decided on 2026-11-06.

## Packages

| Folder                | Package                     | Role                                                  |
| --------------------- | --------------------------- | ----------------------------------------------------- |
| `workspaces/base`     | `@leyyo/websocket`          | the `ws` area, the handlers, the server, the suite    |
| `workspaces/ws`       | `@leyyo/websocket-ws`       | `WsLibProvider` on the `ws` library                   |
| `workspaces/socketio` | `@leyyo/websocket-socketio` | `SocketIoProvider` on Socket.IO (websocket transport) |

- The area is `ws` (fixed by `@leyyo/core`); the package prefix is `websocket-`.
- Two providers that differ (prv.4.1): `ws` speaks plain WebSocket frames, Socket.IO its own
  protocol (events, acknowledgements). The base class is shaped by neither.
- uWebSockets.js is not a provider: it is not on npm and opens its own server, so it cannot share
  the port of the `http-server` provider.

## Sharing the port

The `ws` area `requires: ['http-server']`: WebSocket connections come in on the HTTP server's
port, through the HTTP upgrade.

- `HttpServerProvider` of `@leyyo/server` gets `canUpgrade` and
  `addUpgrade({ path, handle })`. The node, express and fastify providers listen to the `upgrade`
  event of their `http.Server` and pass it to the handler of the path; an upgrade of another path
  is answered with 404 and closed. Function platforms (AWS, Azure, GCP) and the memory provider
  do not support it, so a `ws` provider on them fails at start (prv.2.7).
- The `ws` provider never touches the HTTP provider's `native`.

## Setup

```ts
FastifyProvider.create().fastify({}).http({ port: 8040, contextPath: 'orders-api' }).attach();
WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach();
// or
SocketIoProvider.create().socketIo({ pingTimeout: 20_000 }).ws({ path: '/ws' }).attach();
```

The `ws` library's method is `.wsLib(...)`, because `.ws(...)` is the area's method (prv.7.3).

Leyyo options (`.ws(...)`), the same type for every provider:

| Option                | Default         | Meaning                                                                                                                                                                                               |
| --------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                | `/ws`           | below the HTTP server's context path: `/orders-api/ws`                                                                                                                                                |
| `maxPayloadBytes`     | 1 MB            | a larger message closes the connection (1009)                                                                                                                                                         |
| `allowedOrigins`      | same origin     | the `Origin` values a browser may connect from; without a list only a browser whose `Origin` names the upgrade's `Host` (a client without `Origin` connects either way)                               |
| `pingIntervalMs`      | 30 000          | heartbeat; a connection that misses one is closed                                                                                                                                                     |
| `isBaggageTrusted`    | unset           | whether the upgrade's W3C `baggage` header sets context fields of the connection; unset, `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default); the trace context is read either way |
| `maxMessagesInFlight` | 32              | messages of one connection whose handlers run at once; one more closes the connection (1008)                                                                                                          |
| `maxBufferedBytes`    | 4 MB            | bytes one connection may have waiting to go out; a send beyond it closes the connection (1013; Socket.IO disconnects)                                                                                 |
| `closeTimeoutMs`      | 5 000           | how long a shutdown waits for the close handshakes (1001); the connections still open after it are cut                                                                                                |
| `credentialHeaders`   | `authorization` | the headers an `auth` message may set                                                                                                                                                                 |
| `isAuthRequired`      | off             | until the connection authenticated, every message but `auth` and `ping` is refused (401) and nothing is sent to it; `WS_IS_AUTH_REQUIRED`                                                             |
| `authTimeoutMs`       | 0 (none)        | a connection that has not authenticated within it is closed (1008); `WS_AUTH_TIMEOUT_MS`                                                                                                              |
| `drainTimeoutMs`      | 10 000          | how long a shutdown waits in all for the handlers still running (messages, `@OnConnect`, `@OnDisconnect`); one still running after it is logged and left behind                                       |

A connection takes sends, broadcasts and room messages only once its `@OnConnect` handlers
passed and, with `isAuthRequired`, once it authenticated; `join` of a connection that closed is
ignored.

Options of the library that Leyyo owns are overridden, with a warning at start: `ws`'s
`server`, `port`, `host`, `noServer`, `path`, `maxPayload`, `clientTracking`; Socket.IO's `path`,
`transports` (websocket only), `maxHttpBufferSize`, `cors`, `pingInterval`, `allowRequest`,
`serveClient`.

## Messages

On the wire, the `ws` provider uses JSON text frames; a frame that is not one (not JSON, binary,
no `type`) is answered with an `error` message of `InvalidMessageError`:

```jsonc
{ "type": "orders.create", "id": "7", "data": { ... } }        // client → server
{ "type": "orders.create", "replyTo": "7", "data": { ... }, "language": "tr" }   // the answer, when `id` was given
{ "type": "error", "replyTo": "7", "data": { "name": "leyyo.websocket.MessageNotFoundError", "message": "...", "params": { ... } } }
{ "type": "orders.changed", "data": { ... } }                  // server → client, unasked
```

Socket.IO carries the same three parts natively: the event name is `type`, the first argument
`data`, the acknowledgement callback the answer. The acknowledgement gets `{ data }` or `{ error: { name, message,
params } }`, with `language` when the answer names one.

`language` is WebSocket's `Content-Language` (2026-11-16; before, no answer named its language),
by the rule every Leyyo transport follows: it names the locale of the texts an answer carries
(`callLanguage.locale`) and is given only when there are such texts: an error whose message the
error texts wrote (the process has error texts, the error is not a hidden `InternalError`), or data
of a message whose middleware set a language of its own (`callLanguage.given`). It is read in the
context the texts were written in (the message's fork). An `error` frame the ws provider sends for
a frame it cannot read names the default locale when there are error texts; an error sent unasked
(a message without `id`) names none, as `send(type, data)` has no place for it. Socket.IO carries no close codes: its clients only see that the connection closed. Errors are told apart by `name` only, the FQN of the error class (no codes).

## Handlers

```ts
@WsController()
export class OrderSocket {
  @OnMessage('orders.create')
  create(@Input() input: CreateOrder): Promise<Order> { ... }

  @OnConnect()
  joined(_input: undefined, ctx: HandlerContext): void { ctx.get(WS_CONNECTION).join('orders'); }

  @OnDisconnect()
  left(): void { ... }
}
```

- The area's classes are `WsProvider` and `WsSetup` (prv.2.2); the providers are `WsLibProvider`
  (tech `ws-lib`) and `SocketIoProvider` (tech `socket-io`).
- `@WsController` is the host of the `ws` context (stereotype `ws-controller`, suffix `socket`);
  `@OnMessage(type)` its endpoint. Each method is compiled once with `compileHandler`, so input
  pipes, validation, middleware of the `ws` context (security too), output views and duration
  limits work as in HTTP.
- A message type is dotted kebab-case (`orders.create`); one type has one handler in the process
  (`leyyo.websocket.duplicate-message`). `error` is reserved.
- A message without a handler is answered with `MessageNotFoundError`; a frame that is not JSON
  of the shape above with `InvalidMessageError`; neither closes the connection.
- Contexts (the leyyo `ctx` rules): a connection runs in a context of kind `ws`, opened at the
  upgrade, with the correlation id of the upgrade request's headers or a new one. Each message
  runs in `asl.fork('ws', ...)` of it: the connection's values, its own id. `@OnConnect` runs in
  the connection's context, so values it sets (the user) reach every message.
- Call fields (the leyyo `ctx.9` rules): the rule set `leyyo.websocket.WsCall` (`wsCall`) has
  `path` (the mounted path, context path included), `connectionId` and `event` (the message
  type), all of kind `ws`, none propagated. The connection's context writes `path` and
  `connectionId` with `setAll`; a message's fork inherits them and writes `event`, only for a
  type that has a handler. The core writes `callHandler.name`.
- `WS_CONNECTION` (a token) holds the running connection in the handler context
  (`ctx.setLocal`, the leyyo `ctx.6.2` rule), never in the async local storage: `id`,
  `handshake` (headers and query of the upgrade, ip), `send(type, data)`,
  `close(code?, reason?)`, `join(room)`, `leave(room)`. Handlers read it with
  `ctx.get(WS_CONNECTION)`, from their last parameter.

## Authentication

Decided on 2026-11-15: credentials never travel in a URL (leyyo/caller-mono no longer reads
`Authorization`, `Proxy-Authorization` or `Cookie` from the query stand-in `?--<header>=`, and
`SECURITY_JWT_QUERY` is gone from `@leyyo/security-jwt`). A browser cannot set headers on a
WebSocket, so a client authenticates with its first message after the upgrade, the reserved
`auth` message (`{ type: 'auth', data: { authorization: 'Bearer ...' } }`); not with cookies and
not with one-time tickets in the URL.

- `@OnAuthenticate()` (an endpoint of the `ws` context, like `@OnConnect`) verifies it. The
  base package does not depend on `@leyyo/security`: the application puts its security middleware
  on the handler (`@Authenticate()`), which reads the message's credentials as `CALL_REQUEST`.
  Only the headers of `credentialHeaders` are taken, as texts (`InvalidCredentialsMessageError`
  otherwise).
- When every handler passes, the credentials replace those of the connection's request, the
  connection is authenticated (`WsConnection.isAuthenticated`, the deadline stops) and the answer
  is `true`; the first error is the answer otherwise, and the connection keeps its credentials and
  its state. The handlers run in the connection's context (values they set reach every later
  message) and again for every `auth` (a new token before the old one expires); they are the hook
  once a connection authenticated, `isAuthenticated` telling a first time from a refresh.
- Without an `@OnAuthenticate` handler the server takes no `auth` message (`MessageNotFoundError`
  of the type `auth`): nothing could verify it.
- `isAuthRequired` (`WS_IS_AUTH_REQUIRED`) and `authTimeoutMs` (`WS_AUTH_TIMEOUT_MS`), section
  `WsConfig`; the setup's `.ws(...)` wins over the environment, so `0` and `false` there turn off
  what the environment turned on. Both are off by default: not every service authenticates its
  sockets. Either needs an `@OnAuthenticate` handler (`leyyo.websocket.no-authenticate` at mount).
- What a connection that has not authenticated gets with `isAuthRequired`: only the answers to its
  own messages (`auth`, `ping`, and `UnauthenticatedConnectionError` (401) for every other type,
  with or without a handler, so it learns nothing of the types). No `send` (it returns `false`),
  broadcast or room message reaches it; it may be put into rooms, which reach it once it
  authenticated. Without `isAuthRequired` a connection is served as soon as its `@OnConnect`
  handlers passed, and each message's own `@Authenticate` decides.
- `@OnConnect` still runs at the upgrade, before any `auth`, with the upgrade request only; it
  does not authenticate (leave `@Authenticate` off it).
- The deadline closes with 1008 (policy violation), reason `authentication timeout`; a refused
  `auth` does not stop it.
- Each message's `@Authenticate` still verifies the current credentials, so a token revoked while
  the connection is open is refused from that message on. When the claims the `@OnAuthenticate`
  handlers verified (`AUTH_CLAIMS`) carry `exp` (2026-11-15), the connection is closed at that
  time (1008, `credentials expired`), so broadcasts and room messages stop with the token; an
  `auth` with new credentials before it moves the time (or clears it, for credentials without an
  expiry). A refused `auth` leaves it as it was. Always on: there is no setting.

## Sending

`wsServer` sends from anywhere in the process: `wsServer.send(connectionId, type, data)`,
`await wsServer.broadcast(type, data)`, `await wsServer.toRoom(room, type, data)`. Rooms and
connections are those of this pod.

Across pods: `.ws({ relay })` gives the server a `WsRelay`. `broadcast` and `toRoom` then publish
to the relay instead of sending; every pod, this one included, takes the message from the relay and
sends it to its own connections (all of them, or a room's). `send` stays on this pod: a connection
lives on one pod, so a user is reached on any pod through a room the user's connections join
(`users.<id>`). `wsServer.connectRelay()` starts the relay right after `mount` (the lifecycle does
it); `close` stops it. `pubsubRelay()` of `@leyyo/websocket-pubsub` is the relay over
`@leyyo/pubsub`: one channel per service, `<service>.ws-message-sent`, at most once, like the
sockets. A broker is not used: a message for sockets that are gone is not worth keeping.

What arrives from the relay goes to browsers, so the server takes only a message of its own shape
(2026-11-15): an object with only `type` (dotted kebab-case, not `error`, `ping`, `pong` or
`auth`), `data` (plain JSON: null, booleans, finite numbers, text, lists, plain objects, at most
64 levels) and `room` (text), at most `maxPayloadBytes` as JSON. Anything else (`null`, another
publisher's message on the channel) is dropped and logged (`relay message dropped`, with the
reason), never sent and never thrown. With a relay, `broadcast` and `toRoom` refuse a type the
pods would drop (`leyyo.websocket.invalid-type`). With `WS_RELAY_KEY` the relay's messages are signed
(`hubSigning` of `@leyyo/core`) and one without a valid signature is dropped (2026-11-15). A relay
without the key does not start (the user, 2026-11-16; breaking): its start fails with the
`DeveloperError` `leyyo.websocket.pubsub.missing-relay-key`, which fails the start of the server
(a `DeveloperError` from a relay's start is not tried again), also when the config is not loaded.
An unsigned relay is an explicit opt-in for a single-tenant private network,
`WS_RELAY_IS_UNSIGNED_ALLOWED=true` or `pubsubRelay({ isUnsignedAllowed: true })` (the option wins
over the setting): it takes unsigned messages and starts with a developer warning
(`leyyo.websocket.pubsub.relay.unsigned`), and whoever may publish on the channel then reaches the
browsers within this shape, so keep the channel's credentials to the service.

## Lifecycle

`WsServerHost` mounts the handlers and registers the upgrade on `@OnReady`; on `@OnDrain` it
stops the relay (a failure is logged, the rest still closes), stops taking messages, waits for the
message handlers still running, closes the open connections with 1001 (going away), waits for
their `@OnDisconnect` handlers and stops the provider, which waits at most `closeTimeoutMs` for
the close handshakes before it cuts the rest. The handler waits share one bound,
`drainTimeoutMs` (10 s); so a handler never runs after the drain against resources that later
`@OnDrain` / `@OnShutdown` hooks closed, unless it outlives the bound.

## Call endpoints

`wsServer.mount` reports the path and the message types on the hub with `callEndpointTool` of
`@leyyo/core` (section 9 of leyyo/common-mono's `docs/hooks.md`), all with `area: 'websocket'`,
`role: 'server'` and `tech` the provider's `library` (`ws`, `socket.io`):

- The path, `{ target }`, the mounted path with the context path (`/orders-api/ws`): it stands for
  the connection, and is observed with the first connection.
- Each `@OnMessage` type, `{ target, method: type }` (decided 2026-11-11): the same target, the
  type in `method`, as `hooks.md` defines `method` for a WebSocket event. It is observed with the
  first message of the type that reaches its handler.

All are declared when the server mounts, before the provider starts; marking one used is one
boolean write per connection or message. A type no handler takes is not reported (it comes from
the client), nor are the types the server sends out (`send`, `broadcast`, `toRoom`): role `server`
is what it serves. Metadata only: counts and durations are in `wsMetrics`. There is no client in
this repository (the tests use the libraries' own clients), so nothing is reported with the
`client` role.

## Tests

`wsSuite` of `@leyyo/websocket/testing/suite`: every provider runs it on a real port with the node
HTTP provider of `@leyyo/server-node` (dev dependency).
