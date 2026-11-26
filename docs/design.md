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

## Live (`@leyyo/websocket-live`)

Decided with the user on 2026-11-26; not built yet (todo websocket-110 to websocket-116 of
leyyo/common-mono). Live is one way of working over one socket, in two directions:

- **Up, calls**: the client calls the service's HTTP routes through the socket.
- **Down, events**: the service tells the client which records changed, by a catalog of event
  types the front end builds on; the client fetches what it shows with a call. The two keep a
  screen in step with the service without polling.

The client only asks and only listens: the server never expects an answer to an event.
Prior art: Meteor's DDP (methods up; `added`, `changed`, `removed` down), Firestore's live
queries, GraphQL subscriptions; AsyncAPI is the standard for the catalog.

### Up: calls

A client calls the service's HTTP routes through its open socket instead of a
request per call: the routes, input pipeline, middleware and security of HTTP run as they are, as
the entries of a bulk request do (`@leyyo/app-bulk`); only the transport differs. Prior art:
the virtual requests of Sails.js (`io.socket.get('/users/1')`), the HTTP integrations of an API
Gateway WebSocket API, the connection lifecycle of `graphql-ws`.

- **A plug, not a provider**: `workspaces/live`, `@leyyo/websocket-live`, like
  `@leyyo/websocket-pubsub`; set up with `wsLive({ calls, events })` on the server's setup, each
  direction on its own. The base package
  does not change for it, and nothing below applies to a server without it: other WebSocket
  services keep their behavior (the user: it must not break the other WebSocket work).
- **The message** is the reserved type `http` in the envelope of [Messages](#messages); `id` is
  required, so answers out of order find their call:

  ```jsonc
  { "type": "http", "id": "7", "data": { "method": "GET", "path": "/users/245566?expand=roles", "headers": { "accept-language": "tr" } } }
  { "type": "http", "replyTo": "7", "data": { "status": 200, "headers": { "etag": "\"3\"" }, "body": { ... } } }
  ```

  `path` is the route as HTTP sees it, context path included, with its query; `body` is plain
  JSON. A method whose requests carry no body here (`GET`, `HEAD`, `OPTIONS`) with a `body` is
  answered with 400; the others follow the HTTP server's own rules. Not carried: multipart files
  and streamed answers (SSE, NDJSON), answered with 415 and 406. The call goes through
  `httpServer.dispatch`, so an error is the standard error body of HTTP in `data.body`, with its
  status; the plug's own errors (a frame of another shape) are the base package's `error`
  messages.

- **Headers follow bulk**: an entry of bulk and a message here share one list and one check, moved
  to `@leyyo/common-http` (todo websocket-111) instead of a copy. A message may set only the
  allowed headers (`accept`, `accept-language`, the conditional ones, `idempotency-key`, `prefer`,
  more by config); the headers of who the caller is and where the call comes from
  (`authorization`, `cookie`, `dpop`, `host`, `forwarded`, `x-forwarded-*`, `caller`, the trace
  headers, ...) never, and the same caps on their number and size. The answer keeps only the result
  headers bulk keeps (never `Set-Cookie`).
- **Who calls**: the connection, never the message. The credentials are those the `auth` message
  of [Authentication](#authentication) gave (or the upgrade request's, for a client that can set
  headers), so `@OnAuthenticate` is required with Live (a start error otherwise).
- **No token, no connection (the user's axiom)**: with the calls on, a connection that sends `http`
  before it authenticated is closed, and the client connects again with a token; nothing is
  answered first. The `@Public` routes of HTTP are not reachable without a token here either: open
  calls go over HTTP. The rest of [Authentication](#authentication) is kept as it is: the auth
  deadline, a new `auth` before the expiry moving it (no reconnect needed), the close at `exp`, a
  revoked token refused from the next message on (each call runs its route's `@Authenticate`).
- **Close codes**: unchanged, 1008 with the reasons of [Authentication](#authentication). A
  setting `WS_AUTH_CLOSE_CODE` (default 1008) lets a service close with 4401 instead, so its
  clients tell a token problem from any other close (todo websocket-112); it is opt-in, so no
  client of today sees another code. Socket.IO has no close codes: its clients only see the close.
- **At the expiry**: no new message is taken, the calls running get `drainTimeoutMs`-like grace
  (5 s by default) to answer, then the connection closes. A call whose answer is lost is sent
  again by the client with its `idempotency-key`.
- **Limits**: every message is a call for the rate limits (a limiter on a route counts it, as it
  counts a bulk entry), the cap on handlers in flight of a connection applies, and a frame is at
  most `maxPayloadBytes`.
- **Correlation**: each message gets a correlation id of its own (a connection lives for hours);
  the connection's id is in the call fields (`connectionId` of `wsCall`), so the log lines of one
  connection are still found together.
- **Not through the gateway**: what the gateway does per route (its rate limits, address lists,
  access logs) does not see these calls; a service that relies on it must do it in its own
  middleware. The README says so.

### Down: events

- **The event is thin**: its type and `{ id, revision }`, nothing of the record (the user,
  2026-11-26). A client fetches the record with a call, whose route applies the record and field
  rules, so an event leaks nothing a call would not show and needs no filtering per receiver.
  No list of the changed fields either: it would name a field the receiver may not see.

  ```jsonc
  { "type": "user.record-updated", "data": { "id": "245566", "revision": 8 }, "position": "..." }
  ```

- **The names are the entity's**: the lifecycle topics of leyyo/entity-mono,
  `{entity}.record-created`, `.record-updated`, `.record-trashed`, `.record-recovered`,
  `.record-removed` (`entityNames.eventTopic`), so an event has one name on the broker and on the
  socket. A service may add topics of its own of the same form (`nam.9`: `<domain>.<event>`, past
  tense). The events come from the outbox through the hub (`hub.need`, every pod, as each pod
  has its own connections); the plug does not import `@leyyo/entity`.
- **What the client does with them**: drop the record on `record-removed` or `record-trashed`;
  on `record-updated`, fetch it again when it is on screen and the revision is newer than its own;
  on `record-created`, fetch it or the list when it fits the list on screen. An event whose
  revision is not newer than the client's is skipped, so events out of order do no harm. A client
  may join the events of one record in a short window into one fetch.
- **Subscribe, never everything**: the client names the types it wants,
  `{ type: 'subscribe', id, data: { topics: [...], since? } }`, and may `unsubscribe`. A
  subscription is a room per topic and isolation (the tenant of the connection), so a connection
  gets only its own tenant's events. A subscription is allowed only to a connection whose caller
  may read the entity (its permission to list it); others are refused with 403, and an event of a
  record the caller may not read is still told only by its id, which the call then refuses.
- **No silent gaps**: a socket and the relay deliver at most once, so an event sent while a client
  was away is lost unless it asks. Every event carries a `position`; a client that connects again
  subscribes with `since`, the last position it saw. The server sends the events after it from a
  short buffer per room, or `resync` when the buffer no longer reaches back so far; the client
  then loads its screen again. The buffer is a cache (`g:cas.1.3`): losing it costs a `resync`,
  never a wrong state.
- **The catalog**: the types a service sends live are declared on the plug, listed in the
  service's manifest and in an AsyncAPI document next to its OpenAPI (leyyo/doc-mono); the shape
  of `data` and the literal list of the types are in a types package front ends load (`ng.14`),
  so the front end builds its listeners from that list (websocket-9 is the same contract for the
  plain messages).
- **Pushing nothing else**: events are the only messages the plug sends unasked; answers to calls
  go with `replyTo`. `send`, `broadcast` and `toRoom` of the server stay as they are.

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
