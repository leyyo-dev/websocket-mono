# Design

The WebSocket server of the Leyyo platform: the `ws` area of the leyyo `prv` rules, its base
package and its providers. Decided on 2026-11-06.

## Packages

| Folder                | Package                     | Role                                                   |
| --------------------- | --------------------------- | ------------------------------------------------------ |
| `workspaces/base`     | `@leyyo/websocket`          | the `ws` area, the handlers, the server                |
| `workspaces/testing`  | `@leyyo/websocket-testing`  | `wsSuite`, `wsAuthSuite`, on Vitest (a dev dependency) |
| `workspaces/ws`       | `@leyyo/websocket-ws`       | `WsLibProvider` on the `ws` library                    |
| `workspaces/socketio` | `@leyyo/websocket-socketio` | `SocketIoProvider` on Socket.IO (websocket, polling)   |
| `workspaces/pubsub`   | `@leyyo/websocket-pubsub`   | `pubsubRelay`, broadcasts across pods (a plug)         |
| `workspaces/live`     | `@leyyo/websocket-live`     | `wsLive`, calls up and events down (a plug)            |
| `workspaces/types`    | `@leyyo/websocket-types`    | contract and Live types for front ends, no runtime     |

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
- `WsProvider.start(upgrades, fullPath, sessions)` takes a `WsUpgradeSource` (`addUpgrade`, and
  an optional `addRawPath` for the plain requests of a path prefix, 2026-12-23),
  not the `HttpServerProvider`: the server passes the `http-server` provider, which fits, and a
  host of another runtime or a test passes a source of its own. The handshake is read by
  `handshakeOf` from a `WsUpgradeRequest` (`url`, `headers`, `remoteAddress`), the parts both
  Node.js's `IncomingMessage` and a fetch `Request` have, so the handshake code does not depend on
  `node:http`; a header name is read in lower case, and `ip` and `peer` come only from
  `remoteAddress`, never from a header. A fetch runtime's upgrade (a `WebSocketPair`) is not yet a
  variant of `HttpUpgrade` of `@leyyo/server`.

## Setup

```ts
FastifyProvider.create().fastify({}).http({ port: 8040, contextPath: 'orders-api' }).attach();
WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach();
// or
SocketIoProvider.create().socketIo({ pingTimeout: 20_000 }).ws({ path: '/ws' }).attach();
```

The `ws` library's method is `.wsLib(...)`, because `.ws(...)` is the area's method (prv.7.3).

Leyyo options (`.ws(...)`), the same type for every provider:

| Option                  | Default           | Meaning                                                                                                                                                                                               |
| ----------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                  | `/ws`             | below the HTTP server's context path: `/orders-api/ws`                                                                                                                                                |
| `maxPayloadBytes`       | 1 MB              | a larger message closes the connection (1009)                                                                                                                                                         |
| `allowedOrigins`        | same origin       | the `Origin` values a browser may connect from; without a list only a browser whose `Origin` names the upgrade's `Host` (a client without `Origin` connects either way)                               |
| `pingIntervalMs`        | 30 000            | heartbeat; a connection that misses one is closed                                                                                                                                                     |
| `isBaggageTrusted`      | unset             | whether the upgrade's W3C `baggage` header sets context fields of the connection; unset, `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default); the trace context is read either way |
| `maxConnections`        | none              | connections this pod may have open; an upgrade beyond it is refused with 503 (2026-12-25)                                                                                                             |
| `maxConnectionsPerPeer` | none              | connections one address (the socket's) may have open on this pod; an upgrade beyond it is refused with 429 (2026-12-25)                                                                               |
| `maxMessagesInFlight`   | 32                | messages of one connection whose handlers run at once; one more closes the connection (1008)                                                                                                          |
| `maxAuthWaitMessages`   | 16                | messages of one connection that may wait for its pending `auth`; one more is answered with `AuthWaitFullError` (429) and not kept; `0` lets none wait                                                 |
| `maxAuthWaitBytes`      | `maxPayloadBytes` | bytes of data those waiting messages may hold together; a message that would pass it is answered with `AuthWaitFullError` (429) and not kept                                                          |
| `messageRate`           | none              | messages of one connection in a fixed window (`{ limit, windowMs }`); one more closes the connection (1008)                                                                                           |
| `maxBufferedBytes`      | 4 MB              | bytes one connection may have waiting to go out; a send beyond it closes the connection (1013; Socket.IO disconnects)                                                                                 |
| `closeTimeoutMs`        | 5 000             | how long a shutdown waits for the close handshakes (1001); the connections still open after it are cut                                                                                                |
| `credentialHeaders`     | `authorization`   | the headers an `auth` message may set                                                                                                                                                                 |
| `isAuthRequired`        | on                | until the connection authenticated, every message but `auth` and `ping` is refused (401) and nothing is sent to it; `WS_IS_AUTH_REQUIRED`                                                             |
| `authTimeoutMs`         | 10 000            | a connection that has not authenticated within it is closed (`authCloseCode`); `WS_AUTH_TIMEOUT_MS`                                                                                                   |
| `authCloseCode`         | 1008              | the close code of the auth deadline, the expiry and Live's call before `auth`: 1008 or 3000-4999 (4401); `WS_AUTH_CLOSE_CODE`                                                                         |
| `plugs`                 | none              | packages that take messages of their own types beside the handlers (`wsLive()`); see [Plugs](#plugs)                                                                                                  |
| `drainTimeoutMs`        | 10 000            | how long a shutdown waits in all for the handlers still running (messages, `@OnConnect`, `@OnDisconnect`); one still running after it is logged and left behind                                       |

A connection takes sends, broadcasts and room messages only once its `@OnConnect` handlers
passed and, with `isAuthRequired`, once it authenticated; `join` of a connection that closed is
ignored.

Options of the library that Leyyo owns are overridden, with a warning at start: `ws`'s
`server`, `port`, `host`, `noServer`, `path`, `maxPayload`, `clientTracking`; Socket.IO's `path`,
`maxHttpBufferSize`, `cors`, `pingInterval`, `allowRequest`, `serveClient`. Socket.IO's
`transports` is the application's: websocket alone by default, long polling when it names
`polling` (opt-in, as several pods then need sticky sessions). The plain requests of the ws path
come through `WsUpgradeSource.addRawPath` (`HttpServerProvider.addRawPath` of `@leyyo/server`),
behind the origin check (every request), the security of the connect handlers (the request that
opens the connection) and the limits of the upgrade (websocket-3, 2026-12-23).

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
error texts wrote (the process has error texts, the error is not the hidden `leyyo.core.InternalError`), or data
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

## Lazy controllers

Decided and built on 2026-11-27 (broker-309). `wsServer.lazy(entry, { types })` declares a
controller by the FQN of a unit entry, through `lazyHost` of `@leyyo/core`, as `listeners.lazy` of
leyyo/broker-mono does; the README of `@leyyo/websocket` ("Lazy controllers") has the rules.

- **The types are routed at mount, the class loads on a message.** The declared types are routed,
  checked against the other controllers and the plugs and reported on the hub from the start, read
  without importing the class; the class is imported on the first message of one of its types.
  Not on the first connection: nearly every connection comes right after the start, so that would
  load the class on every pod at once and save nothing.
- **Only `@OnMessage`.** `@OnConnect`, `@OnAuthenticate` and `@OnDisconnect` run for every
  connection and decide at mount whether connections are secured (`isConnectionSecured`), so they
  stay on eager controllers (`leyyo.websocket.lazy-lifecycle-handler`). With `isAuthRequired` a
  connection that has not authenticated is refused before any handler and never triggers a load.
- **A failed load is a failed message.** The message is answered with the hidden 500, logged and
  counted as an error; the connection stays and the next message of the types loads again. A
  WebSocket message has no retry of its own, and closing the connection for it would drop the
  client's other work.
- **The transport library stays eager.** `ws` (about 16 ms and 2.8 MB to load), Socket.IO (about
  57 ms and 4.4 MB) and engine.io (about 16 ms and 3.9 MB) load at start: `native` is used before
  any connection, the packages re-export values of the library, and the upgrade would turn async.

## Message contract (`@WsApi`)

Built 2026-11-26 (todo websocket-9 of leyyo/common-mono): a service's plain WebSocket messages get
a contract both sides share, the way HTTP routes do with `@HttpApi`.

- **The front-end side** lives in the service's types package (`{name}-types`), types only: the
  literal of the message types (`OrderSocketType`, `OrderSocketTypeItems`), the map of messages
  `WsMessages<OrderSocketType, { 'orders.create': { input: CreateOrder; output: Order } }>` and the
  map of the messages sent unasked, joined as `WsContract<Messages, Sends>`. `WsMessages` refuses a
  type of the literal without its spec and a spec the literal does not list.
- **The generic helpers** live in `@leyyo/websocket-types`: `WsMessageType`, `WsInput`,
  `WsOutput`, `WsSentType`, `WsSent`, `WsInputArgs`, the frames on the wire (`WsRequestFrame`,
  `WsReplyFrame`, `WsErrorFrame`, `WsSentFrame`, `WsUpFrame`, `WsDownFrame`) and
  `WsContractSocket<C>`: `send(type, ...input)` settles with the answer's type (the input may be
  left out when it may be `undefined`), `on(type, listener)` gets the data of a send. A front end
  implements `WsContractSocket` on its own client (the leyyo `web` rule: no Leyyo runtime code in a
  front end); none is shipped.
- **The backend side** is `@WsApi` of `@leyyo/websocket` on a class whose methods are `@OnMessage`
  with `@Input` / `@Output`, their bodies `messageContract(...)` (it throws
  `leyyo.websocket.not-implemented`), in the `{name}-contracts` package. `types` (the literal of the
  types package) and `sends` (type to its data's `TypeInput`) are optional; the type parameter
  `@WsApi<OrderSocketContract>(...)` checks them when the code compiles: `types` only of the
  contract's messages, `sends` every type the contract sends and no other (then required).
- **The start check** (`wsServer.mount`, before the handlers are compiled): a `@WsController` that
  extends a `@WsApi` class must override every method of it (`leyyo.websocket.contract-method`),
  keep its type (`contract-type`) and its `@Input` / `@Output` (`contract-io`; the same ones written
  again are fine), and the contract's `@OnMessage` types must be its `types` when given
  (`contract-types`). The contract is the class that carries the `@WsApi` the controller sees. A
  controller without a contract is not touched; a contract controller may take more types of its
  own, as an `@HttpApi` controller may serve more routes.
- **Why a start check** when HTTP checks overrides only in the editor (`leyyo.http.contract-method`
  of `@leyyo/server`'s editor plugin): an unserved route answers with `leyyo.http.not-implemented`
  and shows in the API document; an unserved message would silently answer a front end built
  against the contract. The check runs once per controller at mount, nothing per message.
- **Sends are declarations only**: `wsServer.send`, `broadcast`, `toRoom` and `connection.send`
  stay untyped; the contract's `sends` feed the types of the front end and the AsyncAPI document
  (`send` operations, leyyo/doc-mono), not a check at run time.
- The reserved types (`error`, `ping`, `pong`, `auth`) and Live's are not part of a contract.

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
  is `true`. A message of another shape is answered with its error and the connection keeps its
  credentials and its state. A handler that refuses is answered with its error and the connection
  is closed after the answer (`WS_AUTH_CLOSE_CODE`, `authentication rejected`; 2026-12-02, finding
  12b-38 of the review of 2026-11-30): the handlers run in the connection's context, so a refused
  one may have written a part of the new identity there, and the core has no way to undo the writes
  of a context (a fork whose values are moved on success would need one). The handlers run in the connection's context (values they set reach every later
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
- Messages behind a pending `auth` wait for it (2026-12-23, decided by proposal of the
  leyyo-refactor session, not by the user; found by `nvl-t999` of leyyo/vs-nest-mono). A
  client sends `auth` and its first messages in one go (a browser queues its sends at open), and
  the second used to be refused with 401 a moment before the `auth` passed. Now, from the moment
  an `auth` of a connection that has not authenticated starts until it settles, every other
  message of that connection but `ping` waits in arrival order (`Connection.authWait` of
  `server.ts`):
  - the `auth` passed: its answer is sent first, then the waiting messages go on in arrival order,
    before any message that arrives later (they resume in the same turn of the event loop);
  - a handler rejected it: after the answer of the `auth` each waiting message is answered with
    `UnauthenticatedConnectionError` (401, to its own `replyTo`; an `error` message when it asked
    for no answer), then the connection is closed as before (`authentication rejected`). They are
    refused by the server also when they are a plug's or the server does not require
    authentication: the connection is going away and never runs anything with a half-written
    identity (finding 12b-38);
  - the deadline (`authTimeoutMs`) passed while it was pending: the same refusals, then the close
    (`authentication timeout`);
  - the credentials message was of a wrong shape (`InvalidCredentialsMessageError`, the connection
    stays): the waiting messages go on as they would have without the wait, so with
    `isAuthRequired` each gets its 401 and a plug decides for its own;
  - the connection closed: they end without a handler and without an answer, and nothing of them
    is kept (websocket-t237).
    A message that comes with no `auth` pending is refused at once, as before: nothing waits for an
    `auth` that was never sent. A connection that authenticated keeps no wait: an `auth` with new
    credentials (a refresh) runs beside its messages as before.
  - It holds for every message, not only under `isAuthRequired`: a plug's message
    (`@leyyo/websocket-live` closes a connection that calls before it authenticated, and refuses
    its `subscribe`) and, on a server that does not require authentication, a handler's message
    whose own `@Authenticate` would have read the credentials from before the `auth`.
  - Bounds, per connection: the wait lasts as long as the `auth` handlers run, at most
    `authTimeoutMs` when one is set; at most `maxAuthWaitMessages` messages (16) and
    `maxAuthWaitBytes` bytes of data (`maxPayloadBytes`, 1 MB) wait. A message beyond either is
    answered at once with `AuthWaitFullError` (429, `bound`: `messages` or `bytes`) and not kept;
    the client sends it again after the answer of its `auth`. 16 is half of `maxMessagesInFlight`
    (32): a waiting message counts as running, so the bound has to answer before that cap closes
    the connection (1008), with room left for pings and the `auth` itself; an application that
    lowers `maxMessagesInFlight` to 16 or less lowers this one too. The bytes follow
    `maxPayloadBytes`: any one message the server takes can wait, and a connection that has not
    authenticated never holds more than one frame of the largest size already costs. The bytes
    are those of the data as JSON (a text or a binary value by its length), measured only for a
    message that waits. `messageRate` counts waiting messages as any other.
  - A second `auth` while one is pending runs at once and on its own, as it always did (the
    handlers of both run, each is answered); the wait ends with the first that authenticates the
    connection or is rejected, else with the last one to settle.
  - Cost: one field read per message (`connection.authWait`), `undefined` on a connection that
    authenticated and on a server without `@OnAuthenticate`.
  - Both providers hand their messages to the same `WsSession.receive`, so `ws` and Socket.IO get
    it from the base package (websocket-t239 runs the passing case on both, on real ports); neither has an auth step of its own,
    and the repository has no client package (the test clients send without waiting).
- `@OnConnect` still runs at the upgrade, before any `auth`, with the upgrade request only; it
  does not authenticate (leave `@Authenticate` off it). When a security middleware on it verified
  claims (`AUTH_CLAIMS`) with `exp`, the connection is closed at that time like after an `auth`
  (2026-12-02, finding 12b-37 of the review of 2026-11-30); it is not marked authenticated.
- The deadline closes with `WS_AUTH_CLOSE_CODE` (1008, policy violation, by default), reason
  `authentication timeout`; a refused `auth` does not stop it.
- Each message's `@Authenticate` still verifies the current credentials, so a token revoked while
  the connection is open is refused from that message on. When the claims the `@OnAuthenticate`
  handlers verified (`AUTH_CLAIMS`) carry `exp` (2026-11-15), the connection is closed at that
  time (`WS_AUTH_CLOSE_CODE`, `credentials expired`), so broadcasts and room messages stop with the token; an
  `auth` with new credentials before it moves the time (or clears it, for credentials without an
  expiry). A refused `auth` closes the connection. Always on: there is no setting.

## Close code of credentials

`WS_AUTH_CLOSE_CODE` (`authCloseCode` of `.ws(...)`, which wins; built 2026-11-26) is the close
code of a connection closed for its credentials: the auth deadline, the expiry and the axiom of
Live. 1008 (policy violation) by default, so no client of today sees another code; a service may
pick one of 3000-4999 (4401 by custom) so its clients tell a token problem from any other close.
Any other value fails the setup (`leyyo.websocket.invalid-auth-close-code`) or the config. The
other closes keep theirs (a failing `@OnConnect` and too many messages in flight 1008, a shutdown
1001). Socket.IO carries no close codes: its clients only see that the connection closed.

## Plugs

`.ws({ plugs: [...] })` takes `WsPlug`s (built 2026-11-26): packages that take messages of their
own types beside the handlers, like the relay is a package that carries broadcasts. A server
without plugs runs no plug code; nothing changes for it.

- A plug names its `types`; each is dotted kebab-case, not reserved, and not a handler's or another
  plug's type (`leyyo.websocket.plug-type-taken`, `leyyo.websocket.invalid-type` at mount).
- `mount(host)` runs in `wsServer.mount`, after the handlers were compiled and before the provider
  starts. The host tells whether there is an `@OnAuthenticate` handler and the close code of
  credentials, and `deliver(room, type, data, fields)` sends to the room's connections of this pod
  that may receive (never through the relay: for what every pod hears itself).
- A message of a plug's type reaches `receive` in the connection's context, inside the cap on
  messages in flight, before the check of `isAuthRequired`: the plug decides what a connection
  that has not authenticated gets. While an `auth` of that connection is pending the message waits
  for it first, like a handler's (see "Authentication", 2026-12-23). It answers through `message.answer`, as a handler's answer is
  sent. The connection it sees carries the caller's `request` (`CALL_REQUEST`).
- `expiryGraceMs`: when a plug gives one (the longest counts), a connection whose token expired
  takes no new message, keeps its running ones at most that long and then closes; `0` closes at
  once, as without plugs.
- `close()` runs when the server closes, after the relay stopped and before the connections close.
- `catalog` (optional, 2026-11-26): what the plug takes and sends with the JSON Schemas of their
  data (`WsPlugCatalog`: `takes`, `sends`; a sent type with `isTopic` is one a client subscribes
  to, `details` are facts for the documents). Plain JSON, so a document reads it from the provider
  without the plug's package. A plug without one still has its types reported as call endpoints.
- `WsSocket.send` and `WsConnection.send` take envelope fields (`WsSendFields`, `position` for
  now): the ws provider writes them into the frame, Socket.IO gives them as the event's second
  argument.

## Live (`@leyyo/websocket-live`)

Decided with the user on 2026-11-26 and built the same day (todo websocket-110, 112, 113, 114, 115
and 116 of leyyo/common-mono). Live is one way of working
over one socket, in two directions:

- **Up, calls**: the client calls the service's HTTP routes through the socket.
- **Down, events**: the service tells the client which records changed, by a catalog of event
  types the front end builds on; the client fetches what it shows with a call. The two keep a
  screen in step with the service without polling.

The client only asks and only listens: the server never expects an answer to an event.
Prior art: Meteor's DDP (methods up; `added`, `changed`, `removed` down), Firestore's live
queries, GraphQL subscriptions; AsyncAPI is the standard for the catalog.

### Setup

```ts
WsLibProvider.create()
  .ws({
    path: '/ws',
    plugs: [
      wsLive({
        calls: true,
        events: {
          topics: {
            'user.record-updated': {
              permission: { action: 'list', resource: 'app.User' },
              isolation: ['tenant'],
            },
          },
          isolationOf: () => ({ tenant: asl.find(TENANT) }),
        },
      }),
    ],
  })
  .attach();
```

- **A plug, not a provider**: `workspaces/live`, like `@leyyo/websocket-pubsub`; it goes into
  `plugs` of `.ws(...)` as the relay goes into `relay`, each direction on its own (`calls`,
  `events`; neither is `leyyo.websocket.live.nothing-on`). A plug instance serves one server
  (`leyyo.websocket.live.mounted` for a second mount).
- Live requires an `@OnAuthenticate` handler (`leyyo.websocket.live.no-authenticate` at mount):
  both directions run as the connection's caller.
- Its reserved types (`http`, `subscribe`, `unsubscribe`; `resync` goes down only) are reserved
  only on a server that plugs it in; elsewhere they stay free for handlers.
- Its literals (`LiveMessageType`, `LiveHttpMethod`, `LiveRecordEvent`) live in
  `@leyyo/websocket-types` and are registered by `@leyyo/websocket-live`
  (`leyyo.websocket.LiveMessageType`, ...), the package that uses them; the base package does not
  depend on the types package.

### Up: calls

A client calls the service's HTTP routes through its open socket instead of a request per call:
the routes, input pipeline, middleware and security of HTTP run as they are, as the entries of a
bulk request do (`@leyyo/app-bulk`); only the transport differs. Prior art: the virtual requests
of Sails.js (`io.socket.get('/users/1')`), the HTTP integrations of an API Gateway WebSocket API,
the connection lifecycle of `graphql-ws`.

- **The message** is the type `http` in the envelope of [Messages](#messages); `id` is required
  (`InvalidLiveMessageError`, as an `error` message, otherwise), so answers out of order find
  their call:

  ```jsonc
  { "type": "http", "id": "7", "data": { "method": "GET", "path": "/users/245566?expand=roles", "headers": { "accept-language": "tr" } } }
  { "type": "http", "replyTo": "7", "data": { "status": 200, "headers": { "etag": "\"3\"" }, "body": { ... } } }
  ```

  `path` is the route as HTTP sees it, context path included, with its query; `body` is plain
  JSON. `GET`, `HEAD` and `OPTIONS` with a `body` are answered with 400
  (`LiveBodyNotAllowedError`); a `content-type` that is not JSON (a multipart form) with 415; an
  `accept` of a stream, or a route that answers with one (SSE, NDJSON), with 406. `dispatch` reads
  a stream to its end where it cannot pipe it, so an endless one ends only at the server's buffer
  timeout: streams stay on HTTP. The call goes through `httpServer.dispatch` of `@leyyo/server`,
  so an error is the standard error body of HTTP in `data.body`, with its status. Leyyo's own
  endpoints (under `/leyyo/` below the context path) are answered with 404, as through a bulk.

- **Headers follow bulk**: an entry of bulk and a message here share one list and one check,
  `virtualCallHeaders` of `@leyyo/common-http`. A message may set only the headers of
  `WS_LIVE_CALL_HEADERS` (`accept`, `accept-language`, the conditional ones, `idempotency-key`,
  `prefer`; `WS_LIVE_CALL_DENIED_HEADERS` adds refused ones); the headers of who the caller is and
  where the call comes from (`authorization`, `cookie`, `dpop`, `host`, `forwarded`,
  `x-forwarded-*`, `caller`, the trace headers, ...) never (a list naming one fails the mount,
  `leyyo.websocket.live.header-not-allowable`), and the same caps on their number and size
  (`WS_LIVE_CALL_MAX_HEADERS`, `WS_LIVE_CALL_MAX_HEADER_BYTES`; 431). The answer keeps only the
  result headers bulk keeps (never `Set-Cookie`), in lower case.
- **Who calls**: the connection, never the message. The call gets the connection's request
  headers (the upgrade's, with the credentials its `auth` message gave), without those of the
  upgrade itself (`upgrade`, `sec-websocket-*`, `origin`, ...) and with the upgrade's cookies
  only as `WS_LIVE_INHERITED_COOKIES` names them (none by default: the connection authenticates
  with `auth`, never with cookies).
- **No token, no connection (the user's axiom)**: a connection that sends `http` before an `auth`
  message passed (`isAuthenticated`) is closed (`WS_AUTH_CLOSE_CODE`, reason
  `unauthenticated call`), and the client connects again with a token; nothing is answered first.
  A client that set `Authorization` on its upgrade still sends `auth` once. The `@Public` routes
  of HTTP are not reachable without a token here either: open calls go over HTTP. The rest of
  [Authentication](#authentication) is kept as it is: the auth deadline, a new `auth` before the
  expiry moving it, the close at `exp`, a revoked token refused from the next message on (each call
  runs its route's `@Authenticate`).
- **At the expiry**: no new message is taken, the calls running get `WS_LIVE_EXPIRY_GRACE_MS`
  (5 s by default) to answer, then the connection closes (`WS_AUTH_CLOSE_CODE`,
  `credentials expired`); the base server does it for a plug's `expiryGraceMs`, only with the
  calls on. A call whose answer is lost is sent again by the client with its `idempotency-key`.
- **Limits**: every message is a call for the rate limits (a limiter on a route counts it, as it
  counts a bulk entry), the cap on handlers in flight of a connection applies, and a frame is at
  most `maxPayloadBytes`.
- **Correlation**: each message gets a correlation id of its own (a connection lives for hours),
  sent to the route in the correlation header; the connection's id is in the call fields of the
  message (`connectionId` of `wsCall`). The route's own context is opened by `dispatch`.
- **Not through the gateway**: what the gateway does per route (its rate limits, address lists,
  access logs) does not see these calls; a service that relies on it must do it in its own
  middleware. The README says so.

### Down: events

- **The event is thin**: its type and `{ id, revision }`, nothing of the record (the user,
  2026-11-26). A client fetches the record with a call, whose route applies the record and field
  rules, so an event leaks nothing a call would not show and needs no filtering per receiver.
  No list of the changed fields either: it would name a field the receiver may not see.

  ```jsonc
  {
    "type": "user.record-updated",
    "data": { "id": "245566", "revision": 8 },
    "position": "8@245566",
  }
  ```

- **The names are the entity's**: the lifecycle topics of leyyo/entity-mono,
  `{entity}.record-created`, `.record-updated`, `.record-trashed`, `.record-removed`
  (`entityNames.eventTopic`), so an event has one name on the broker and on the
  socket. A service may add topics of its own of the same form (`nam.9`: `<domain>.<event>`, past
  tense). Only the topics declared on the plug are needed from the hub
  (`hub.need('websocket', topic)`, mode `broadcast`: every pod, as each pod has its own
  connections) and may be subscribed. The plug reads the data
  of an entity event (`EntityEventData` of its outbox): `id` (text, or a number taken as text),
  `revision` (a whole number) and `isolation` (the record's isolation values by name). An event
  of another shape, or without a value of the topic's isolation, is dropped (debug log).
  Since 2026-12-25 an event with an isolation on a topic that declares none is dropped too, with a
  developer warning (`isolation: []` declares that every tenant's events are open).
- **The plug declares its reader (2026-12-23).** Since `@leyyo/entity` 2.0.129 a write leaves a
  lifecycle event only when something reads it, and a need of the hub is not known to a
  repository; without a declaration the rooms get nothing. `LiveLifecycleNeeds`
  (`live-lifecycle-needs.ts`), started by `LiveEvents.mount` and stopped by `close`, declares
  `entities.$leyyo.needLifecycle(fqn, { events })` for every repository of the process whose
  lifecycle topics (`entityNames.eventTopic(fqn, event)`, over `LiveRecordEventItems`) are among
  the declared ones: only the events a topic names. A topic cannot be turned back into an FQN
  (the key is lower-cased), so the match goes from the repositories to the topics; the need
  itself is kept by FQN and asked at every write, independent of the repository, but the FQN is
  only known once the repository exists, so `repositories.onAdded` declares one made after the
  mount (websocket-t228 to t230). Decided by the session that did the work, not by the user:
  `@leyyo/entity` becomes an optional peer of `@leyyo/websocket-live` (`^2.0.129`), loaded with a
  dynamic `import()` at the mount, since `mount` is synchronous and an application without
  entities must not need the package; a module that is not installed means no repository and
  nothing to declare, any other load error is logged (`warn`). The cost: a write in the instant
  between the mount and the end of the load leaves no event. The other way, the entity area
  reading the needs of the hub by itself, was not taken: it is entity-mono's to decide. The
  writer in another service cannot be reached from here: its application declares
  `entities.hook({ lifecycle: { events } }, { models })`. `record-recovered` left
  `LiveRecordEvent` the same day (entity-mono removes the event).
- **What the client does with them**: drop the record on `record-removed` or `record-trashed`;
  on `record-updated`, fetch it again when it is on screen and the revision is newer than its own;
  on `record-created`, fetch it or the list when it fits the list on screen. An event whose
  revision is not newer than the client's is skipped, so events out of order do no harm. A client
  may join the events of one record in a short window into one fetch.
- **Subscribe, never everything**: the client names the topics it wants,
  `{ type: 'subscribe', id, data: { topics: [...], since? } }`, and may `unsubscribe`
  (`{ topics }`); both answer `{ topics }`. All topics of one `subscribe` are taken, or none. A
  subscription is a room per topic and isolation (`live:<topic>#tenant=t1`), so a connection gets
  only its own tenant's events: a topic declares its isolation names, and `isolationOf` of the
  plug reads the caller's values in the connection's context (an isolated topic without it is
  `leyyo.websocket.live.no-isolation-reader`). Each topic declares the permission a subscriber
  needs (`{ action, resource }`), asked of `permissionCheck.has` of `@leyyo/core` in the
  connection's context (the permissions its `@OnAuthenticate` handlers loaded); a caller without
  it, or without a value of the topic's isolation, is refused with 403
  (`LiveSubscriptionForbiddenError`); an undeclared topic with 404 (`LiveTopicNotFoundError`); a
  connection that has not authenticated with 401 (`UnauthenticatedConnectionError`). Without a
  security hook every caller may, as everywhere in Leyyo. An event of a record the caller may not
  read is still told only by its id, which the call then refuses.
- **No silent gaps**: a socket and the relay deliver at most once, so an event sent while a client
  was away is lost unless it asks. Every event carries a `position` (opaque; today
  `<revision>@<id>`, which every pod derives alike from the event); a client that connects again
  subscribes with `since`, the last position it saw: one for every topic, or one per topic
  (`{ "user.record-updated": "8@245566" }`). The server answers, then sends the events after it
  from a short buffer per room, or `resync` (`{ topic }`) when the buffer no longer has it; the
  client then loads its screen again. The buffer is memory per pod, bounded by count
  (`WS_LIVE_BUFFER_SIZE`, 100 per room) and age (`WS_LIVE_BUFFER_MS`, 2 minutes); every pod hears
  the same events, so a client may resume on any pod. It is a cache (`g:cas.1.3`): losing it costs
  a `resync`, never a wrong state. An event a room heard already (the same position, a broker
  delivering again) is not sent again. The answer, the replay and joining the room run with nothing
  in between, so no event is lost or doubled at that moment. Pods may hear the events of different
  records in a different order, so a resume on another pod may send an event again or, rarely,
  miss one that came near `since`; the revision tells the client which events are news.
- **The catalog** (websocket-115, 2026-11-26): the types a service sends live are declared on the
  plug (its `topics`), and `wsLive(...)` gives them as its `catalog` (`WsPlugCatalog` of the base
  package): the messages it takes (`http`, `subscribe`, `unsubscribe`, with their answers) and
  sends (each topic with `isTopic` and its `permission` and `isolation` in `details`, and
  `resync`), their data as JSON Schemas written after `@leyyo/websocket-types`. The AsyncAPI
  document of `@leyyo/doc-asyncapi` (leyyo/doc-mono) reads it from `plugs` of the `ws` provider
  in the provider registry of `@leyyo/core`, as it reads the provider's `path` and `library`; the
  server reports the types and topics as call endpoints ([Call endpoints](#call-endpoints)).
  Neither repository imports the other and the core is unchanged. The shapes of the messages and
  the literal lists are in `@leyyo/websocket-types` (types only, no runtime dependencies), which
  front ends load (`ng.14`). The types have no runtime form, so the schemas are written by hand
  next to them and kept in step on review.
- **Pushing nothing else**: events and `resync` are the only messages the plug sends unasked;
  answers to calls go with `replyTo`. `send`, `broadcast` and `toRoom` of the server stay as they
  are.

### Settings

`LiveConfig` (`WS_LIVE_*`; lists separated by `;`):

| Key                             | Default          | Meaning                                              |
| ------------------------------- | ---------------- | ---------------------------------------------------- |
| `WS_LIVE_CALL_HEADERS`          | the list of bulk | the headers a call may set itself                    |
| `WS_LIVE_CALL_DENIED_HEADERS`   | none             | more headers no call may set                         |
| `WS_LIVE_CALL_MAX_HEADERS`      | 20               | the most headers of a call (431)                     |
| `WS_LIVE_CALL_MAX_HEADER_BYTES` | 8192             | the most bytes of a call's headers (431)             |
| `WS_LIVE_INHERITED_COOKIES`     | none             | the upgrade's cookies the calls get, by name         |
| `WS_LIVE_EXPIRY_GRACE_MS`       | 5000             | the grace of the running calls at the token's expiry |
| `WS_LIVE_BUFFER_SIZE`           | 100              | the most events of a room the buffer keeps           |
| `WS_LIVE_BUFFER_MS`             | 120000           | how long the buffer keeps an event; `0` keeps none   |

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

One relayed message is the server's own (2026-12-26): `leyyo:disconnect-user`, with the user's id as
its data, closes that user's connections on every pod (`wsServer.disconnectUser`, called by
`userSignOut` of `@leyyo/caller`). Its colon keeps it out of the message types, so an application
cannot send it by name and it never reaches a browser. A pod of an older version drops it, so
during a rolling update its connections stay. The server reads the user from `caller.userId`, hence
the peer `@leyyo/caller`; rooms were not used for it, since a connection that joined none would
silently stay open.

**Revoked credentials** (2026-12-30, websocket-272). `@leyyo/websocket` and `@leyyo/security` do not
know each other: security reports to `revocationSignal` of `@leyyo/core`, the server listens. It
does not use the relay, as every pod hears the hub itself. A connection takes its session and token
wherever it takes its user (connect, `auth`, a message with a check of its own), except from a
message that ran past a new `auth`: it would bring the old token back, and a revocation of the new
one would miss the connection. No grace for the running calls (`expiryGraceMs`), unlike the expiry:
a revocation is meant to stop them.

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

A client that goes away ends the outgoing calls of the handlers and plugs running for it, a close of
this side never does (the user's decision, 2026-12-25: a deploy must not cut a payment in flight).
The connection keeps the handler contexts running for it and aborts them, rather than giving each
a signal of the connection to follow: a connection lives long, and `follow` never removes its
listener, so every message would leave one behind (websocket-t262 to websocket-t266).

### A server attached after the host mounted (2026-12-23, record-39)

Decided by the agent that did the todo item, not by the user yet.

`WsServerHost` has no bootstrap hook: it mounts at `ready`, so a server attached in any bootstrap
hook, or in a ready hook that says `before: [WsServerHost]`, is found (websocket-t222, t226). The
trap of record-39 was one stage later: a server attached after the host's ready hook (inside a
ready hook that runs after it, or while the application runs) was never mounted, got no
`websocket-<name>` check and its relay never started, without a word. It only happens to an
application without `@WsController` classes (a server that only sends, or one whose plugs take
the messages, as Live): with controllers and no server the host's mount had already refused the
start (`leyyo.websocket.no-server`).

1. **It joins, it is not refused.** A late server can be served: the upgrades of a path are looked
   up per request by the `http-server` providers, so a path added to a listening server is taken
   (tried by hand with `WsLibProvider` on `NodeHttpProvider` after the start; Socket.IO's
   `addRawPath` was not tried). The application has no controllers to route, so nothing of the
   mount is missed. Refusing it would only move the attach line of a working setup.
2. **The watch.** `onAttach` of the area (`provider.defineArea`) tells `wsAttachWatch`
   (`src/ws/attach-watch.ts`, internal), watched from the host's ready hook until its stop,
   forgotten by `testResets`. The area holds one server, so the watch is told only when none was
   attached in time: one mount, by `start` or by `_startLate`, never both (websocket-t226).
3. **`_startLate`** runs in the attach: `wsServer.mount` with the host's container, then the
   health check. What the mount refuses (`leyyo.websocket.no-http-server`,
   `leyyo.http.upgrade-unsupported`, a taken path) reaches the caller of `attach()`
   (websocket-t224); the provider stays in the pool, as the core says of a throwing `onAttach`.
4. **The relay keeps its stage.** During the start the relay of a late server starts in `serve`
   with the others' rule (common-1774: never before the checks passed), and a relay that is
   refused fails the start there. So there is no `connectLate` at `ready` and `verify`, which the
   MQTT broker host needs for its listen: nothing of a late server runs before `serve`. After
   `serve` the relay starts at once; a refused one is logged as an error (`A WebSocket server
attached after the start failed to start its relay`, websocket-t225); an unreachable one is
   tried again in the background as always, the check `DOWN` meanwhile (not tested for a late
   server).
5. **Not covered.** `wsServer.lazy(...)` after the mount is still refused
   (`leyyo.websocket.lazy-after-start`), and a controller class defined after the start is not
   routed: a late server serves what the first mount would have.

## Call endpoints

`wsServer.mount` reports the path and the message types on the hub with `callEndpointTool` of
`@leyyo/core` (section 9 of leyyo/common-mono's `docs/hooks.md`), all with `area: 'websocket'`,
`role: 'server'` and `tech` the provider's `library` (`ws`, `socket.io`):

- The path, `{ target }`, the mounted path with the context path (`/orders-api/ws`): it stands for
  the connection, and is observed with the first connection.
- Each `@OnMessage` type, `{ target, method: type }` (decided 2026-11-11): the same target, the
  type in `method`, as `hooks.md` defines `method` for a WebSocket event. It is observed with the
  first message of the type that reaches its handler. The types of a lazy controller are declared
  the same way at mount, before its class loads.

- The types of the plugs (Live's `http`, `subscribe`, `unsubscribe`), the same way: observed with
  the first message of the type that reaches the plug (2026-11-26).
- The topics of the plugs (`isTopic` in their catalog, Live's declared topics), the same way:
  a client subscribes to them, so the server serves them; observed with the first event delivered.

All are declared when the server mounts, before the provider starts; marking one used is one
boolean write per connection or message. A type no handler takes is not reported (it comes from
the client), nor are the other types the server sends out (`send`, `broadcast`, `toRoom`, a plug's
notices such as `resync`): role `server` is what it serves. Metadata only: counts and durations are in `wsMetrics`. There is no client in
this repository (the tests use the libraries' own clients), so nothing is reported with the
`client` role.

Without a transport of the hub for the area `calls` (or the default) nothing is kept, sent or
read (2026-12-23, `@leyyo/core` 2.0.271; until then the endpoints were remembered for a hub that
might come). A hub attached after the mount still learns them: the server registers itself as
the source of `('websocket', 'server')` (`callEndpointTool.registerSource`), read once when the
transport comes, so no `leyyo.core.hub.endpoints.early` warning names the server
(websocket-t231 … websocket-t233). The source and the mount share one builder (`_endpointsOf`),
over the path, the mounted types and the plugs the server keeps to route its messages; no list
is kept only for it. A server that closed gives nothing. Taken by the session that works the
todo, not by the user yet. Tested over a real port with both libraries and lazy controllers
(websocket-t240 with ws, websocket-t241 with Socket.IO, 2026-12-24, common-2069): the types of a
controller of `wsServer.lazy` or `@Lazy()` are told once with the others, without loading its class.

## Tests

`wsSuite` of `@leyyo/websocket-testing`: every provider runs it on a real port with the node
HTTP provider of `@leyyo/server-node` (dev dependency).
