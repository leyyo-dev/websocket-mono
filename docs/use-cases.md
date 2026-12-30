# Use cases

The reasons behind the features of the WebSocket server (`@leyyo/websocket` and its providers),
written down when they were decided, so the examples, the tutorials and the getting-started guide
can tell the story behind each API. One section per feature: the situation, what NestJS does,
what Leyyo offers and why it is shaped this way. The design itself is in `design.md`.

## WebSocket on the HTTP port, on every server provider (2026-11-06)

**Situation.** A service serves REST and pushes live updates to browsers. Operations wants one
port, one ingress rule and one TLS setup, and the team may move the service from Express to
Fastify or to plain `node:http` later.

**In NestJS.** A gateway without a port joins the HTTP server of the platform, through
`@nestjs/platform-ws` or `@nestjs/platform-socket.io`; this works well. On a function platform
(serverless-express on Lambda) there is no upgrade, and nothing says so before the first client
fails to connect.

**What Leyyo offers.** The `ws` area requires an `http-server` provider and takes its upgrades
through `addUpgrade`; the node, express and fastify providers hand them on, and an upgrade of
another path is answered with 404. On a provider that cannot upgrade (AWS, Azure, GCP, memory)
the `ws` provider fails at start.

```ts
FastifyProvider.create().fastify({}).http({ port: 8040, contextPath: 'orders-api' }).attach();
WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach();
// the socket is at /orders-api/ws
```

**What it brings.**

- One port, and the context path applies to the socket as to the routes.
- Changing the HTTP provider does not touch the socket code.
- A setup that cannot work fails at start, not at the first connection.

**Why it is shaped this way.** The `ws` provider never touches the HTTP provider's `native`; it
uses only `canUpgrade` and `addUpgrade`. That is also why uWebSockets.js is not a provider: it
opens its own server and cannot share the port.

**websocket-u15**

## The same handlers on ws and on Socket.IO (2026-11-06)

**Situation.** One team wants plain WebSocket frames for a mobile client; another wants Socket.IO
for its acknowledgements. The handlers are the same business code either way.

**In NestJS.** The adapter is swappable (`WsAdapter`, `IoAdapter`), but the message shape is not:
platform-ws expects `{ event, data }`, acknowledgements exist only on Socket.IO, and rooms only on
Socket.IO. Code that uses `client.join(...)` does not run on platform-ws.

**What Leyyo offers.** One base class, `WsProvider`, shaped by neither library, and two providers:
`WsLibProvider` (JSON text frames with `type`, `id`, `replyTo`) and `SocketIoProvider` (the event
name is `type`, the acknowledgement is the answer). Rooms, sends and errors work on both.

```ts
SocketIoProvider.create().socketIo({ pingTimeout: 20_000 }).ws({ path: '/ws' }).attach();
```

**What it brings.**

- Switching the library is one line of setup; handlers, rooms and errors stay.
- The Leyyo options (`.ws(...)`) have one type for both providers.
- Options of the library that Leyyo owns (`maxPayload`, `path`, `cors`, ...) are
  overridden with a warning at start, so the two never disagree silently.

**Why it is shaped this way.** The library's own options keep their own method (`.wsLib(...)`,
`.socketIo(...)`), because `.ws(...)` is the area's method. Socket.IO runs on its websocket
transport unless long polling is asked for (below).

**websocket-u16**

## Messages through the same pipeline as HTTP

**Situation.** A message `orders.create` needs the same input validation, security middleware,
output views and time limits as `POST /orders`. A team does not want a second set of rules for
sockets.

**In NestJS.** Pipes, guards, interceptors and filters work on gateways, which is good; errors must
be `WsException` or are swallowed into a generic `Internal server error`, and the answer's shape
is left to the team.

**What Leyyo offers.** `@WsController` hosts the `ws` context and `@OnMessage(type)` is its
endpoint; each method is compiled once with `compileHandler` of `@leyyo/core`, so `@Input`,
`@Output`, middleware of the `ws` context and duration limits work as in HTTP. Errors go out by
the FQN of their class, with params.

```ts
@WsController()
export class OrderSocket {
  @OnMessage('orders.one')
  @Input(OrderIdDto)
  @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> { ... }
}
```

```jsonc
{ "type": "orders.one", "id": "7", "data": { "orderId": 13 } }
{ "type": "error", "replyTo": "7", "data": { "name": "...OrderLockedError", "message": "...", "params": { ... } } }
```

**What it brings.**

- Rules, views and PII masks written for HTTP apply to sockets unchanged.
- An unknown type is `MessageNotFoundError`, a broken frame `InvalidMessageError`; neither closes
  the connection.
- Duplicate message types fail at mount (`leyyo.websocket.duplicate-message`); `error`, `ping`,
  `pong` and `auth` are reserved.
- Answers carry `language` when they hold texts in a language (2026-11-16), as every Leyyo
  transport names its `Content-Language`.

**websocket-u17**

## Authentication after the upgrade, never in the URL (2026-11-15)

**Situation.** A browser cannot set headers on a WebSocket. Teams put the token in the query
string, where it ends up in proxy logs and browser history, or in a cookie, which opens the door
to cross-site socket hijacking.

**In NestJS.** Nothing is prescribed. A typical gateway reads a token from the handshake in
`handleConnection` (Socket.IO's `handshake.auth` keeps it out of the URL; plain ws has no such
place, so the query string is used), and a guard checks each message. A connection that never
authenticates stays open.

**What Leyyo offers.** The client sends a reserved `auth` message after the upgrade, and
`@OnAuthenticate()` handlers verify it with the application's own security middleware.
`isAuthRequired` refuses every other message until then (401, `UnauthenticatedConnectionError`)
and sends it nothing; `authTimeoutMs` closes a connection that never authenticates (1008).

```ts
@WsController()
export class OrderSocket {
  @OnAuthenticate()
  @Authenticate() // @leyyo/security; reads the auth message's headers as CALL_REQUEST
  signedIn(_input: undefined, ctx: HandlerContext): void { ... }
}

WsLibProvider.create().ws({ path: '/ws', isAuthRequired: true, authTimeoutMs: 5_000 }).attach();
```

```jsonc
{ "type": "auth", "id": "1", "data": { "authorization": "Bearer ..." } }
```

**What it brings.**

- Credentials never travel in a URL; leyyo/caller-mono and `@leyyo/security-jwt` no longer read
  them from the query.
- An unauthenticated connection learns nothing: every type is answered 401, with or without a
  handler, and no broadcast or room message reaches it.
- A new `auth` before the token expires refreshes the credentials; `isAuthenticated` tells a first
  sign-in from a refresh.
- A client sends `auth` and its first messages in one go: what comes while the `auth` is verified
  waits for it and runs in arrival order once it passed (refused with 401 when it did not), at
  most `maxAuthWaitMessages` (16) messages and `maxAuthWaitBytes` per connection; one more is
  answered with `AuthWaitFullError` (429). Added 2026-12-23; it has no use case id of its own yet.
- Only the headers of `credentialHeaders` (default `authorization`) are taken from the message.

**Why it is shaped this way.** The base package does not depend on `@leyyo/security`; the
application puts its middleware on the handler. Authentication is required by default, with a
deadline of 10 s (since 2026-12-25, nvl-1075; before, both were off): a server that verifies an
`auth` message should not serve the connections that never send one. A server with no
`@OnAuthenticate` handler does not authenticate its sockets and stays public unless a setting
states the requirement, which then fails at mount (`leyyo.websocket.no-authenticate`); anonymous
connections next to an `@OnAuthenticate` handler are stated with `isAuthRequired: false`.

**websocket-u18**

## Connections that close when the token expires (2026-11-15)

**Situation.** A user's token expires or is revoked, but the socket stays open for hours and keeps
receiving broadcasts and room messages.

**In NestJS.** A per-message guard refuses requests with an expired token, but pushes from the
server do not pass a guard; closing the socket at expiry is code the team writes, if it remembers.

**What Leyyo offers.** When the claims the `@OnAuthenticate` handlers verified carry `exp`, the
connection is closed at that time (1008, `credentials expired`); an `auth` with new credentials
before it moves the time. Each message's `@Authenticate` still verifies the current credentials,
so a revoked token is refused from that message on.

**What it brings.**

- Pushes stop with the token; nothing reaches a user who is no longer signed in.
- No setting to forget: it is always on.

**websocket-u19**

## Rooms and broadcasts across pods (2026-11-06)

**Situation.** The service runs on five pods. A user's browser is connected to one of them; an
order changes on another, and the user must see it.

**In NestJS.** Socket.IO has rooms, and `@socket.io/redis-adapter` carries them across pods; that
works well. Plain ws (platform-ws) has no rooms at all, so a team on it builds rooms and a Redis
fan-out by hand.

**What Leyyo offers.** `wsServer` sends from anywhere in the process, and with a relay its
`broadcast` and `toRoom` reach every pod. `pubsubRelay()` of `@leyyo/websocket-pubsub` is the
relay over `@leyyo/pubsub`, one channel per service (`<service>.ws-message-sent`), on ws and on
Socket.IO alike.

```ts
WsLibProvider.create().ws({ path: '/ws', relay: pubsubRelay() }).attach();

// in @OnConnect: connection.join(`users.${userId}`)
await wsServer.toRoom(`users.${order.userId}`, 'orders.changed', order);
await wsServer.broadcast('prices.changed', prices);
```

**What it brings.**

- Rooms on plain WebSocket too, and the same code whether one pod or fifty run.
- A user is reached on any pod through a room the user's connections join.
- The broker is whichever `@leyyo/pubsub` provider the service already uses, not one more Redis.

**Why it is shaped this way.** Delivery is at most once, like the sockets themselves: a message for
sockets that are gone is not worth keeping, so a broker with persistence is not used.
`wsServer.send(connectionId, ...)` stays on this pod, because a connection lives on one pod.

**websocket-u20**

## A relay that browsers can trust (2026-11-15, key required 2026-11-16)

**Situation.** Whatever arrives on the relay channel goes straight to browsers. Another publisher
on the same channel, or anyone who gets the channel's credentials, could push messages to every
user.

**In NestJS.** The Redis adapter trusts everything on its channels; protecting them is left to the
Redis setup.

**What Leyyo offers.** The relay's messages are signed with `WS_RELAY_KEY` (`hubSigning` of
`@leyyo/core`), and a message without a valid signature is dropped. A relay without the key does
not start (`leyyo.websocket.pubsub.missing-relay-key`); an unsigned relay is an explicit opt-in
for a private network, with a developer warning.

```ts
pubsubRelay(); // WS_RELAY_KEY, and WS_RELAY_PREVIOUS_KEY during a rotation
pubsubRelay({ isUnsignedAllowed: true }); // or WS_RELAY_IS_UNSIGNED_ALLOWED=true
```

**What it brings.**

- Only the pods of the service can reach its browsers.
- Every message must have the server's own shape (`type`, plain JSON `data`, `room`, at most
  `maxPayloadBytes`); anything else is dropped and logged, never sent and never thrown.
- Keys rotate without downtime (`WS_RELAY_PREVIOUS_KEY`).
- With a relay, `broadcast` and `toRoom` refuse a type the pods would drop
  (`leyyo.websocket.invalid-type`), so the mistake shows at the sender.

**websocket-u21**

## Limits a slow or noisy client cannot break

**Situation.** One client floods the server with messages; another reads so slowly that the
server's send buffer grows without end; a page on another site opens sockets with the user's
cookies.

**In NestJS.** Payload size is a library option (`maxPayload`, `maxHttpBufferSize`); limits on
handlers in flight and on buffered bytes are not there, and the origin check is the Socket.IO
`cors` option or code in `handleConnection` for plain ws.

**What Leyyo offers.** The same limits on every provider, in `.ws(...)`:

```ts
WsLibProvider.create()
  .ws({
    path: '/ws',
    maxPayloadBytes: 1_048_576, // larger: closed with 1009
    maxMessagesInFlight: 32, // one more: closed with 1008
    maxAuthWaitMessages: 16, // one more behind a pending auth: answered with 429, not kept
    maxBufferedBytes: 4_194_304, // more waiting to go out: closed with 1013
    allowedOrigins: ['https://app.velo.example'], // default: same origin only
    pingIntervalMs: 30_000,
  })
  .attach();
```

**What it brings.**

- A client cannot pin the event loop or the memory of a pod.
- Browsers of other origins are refused by default, without code.
- A dead connection is found by the heartbeat and closed.

**websocket-u22**

## Contexts per connection and per message

**Situation.** Logs of a socket message must carry the user and a correlation id; the trace must
link the message to the upgrade request; values set when the connection opened (the user) must be
there in every message.

**In NestJS.** The socket object is passed around; correlation ids and async local storage
(nestjs-cls) are set up by hand per message.

**What Leyyo offers.** A connection runs in a context of kind `ws`, opened at the upgrade with its
correlation id; each message runs in a fork of it, with its own id. `@OnConnect` runs in the
connection's context, so what it sets reaches every message. The call fields `wsCall.path`,
`wsCall.connectionId` and `wsCall.event` are in every log line; the connection itself is in the
handler context, `ctx.get(WS_CONNECTION)`, never in the async local storage.

```ts
@OnConnect()
joined(_input: undefined, ctx: HandlerContext): void {
  const connection = ctx.get(WS_CONNECTION);
  asl.set(USER, connection.handshake.query['user']);
  connection.join(`users.${connection.handshake.query['user']}`);
}
```

**What it brings.**

- Traces and correlation follow the upgrade's `traceparent`; W3C `baggage` sets context fields only
  when the server trusts it: `isBaggageTrusted` when set, else `PROPAGATION_TRUSTED_KINDS` of
  `@leyyo/core` (none by default).
- No socket object leaks into services; they read the context as on every transport.

**websocket-u23**

## Shutdown that drains sockets

**Situation.** A rolling deploy stops a pod while sockets are open and messages are in flight.
Clients should reconnect elsewhere cleanly, and no handler should run against a database pool
that was already closed.

**In NestJS.** `enableShutdownHooks` closes the gateway's server; open connections are cut, and
handlers still running are not awaited.

**What Leyyo offers.** On drain, `WsServerHost` stops the relay, stops taking messages, waits for
running handlers, closes every connection with 1001 (going away), waits for their `@OnDisconnect`
handlers and the close handshakes. The waits share one bound, `drainTimeoutMs` (10 s), and the
close handshakes `closeTimeoutMs` (5 s).

**What it brings.**

- Clients see 1001 and reconnect to another pod.
- Handlers finish before later `@OnDrain` and `@OnShutdown` hooks close their resources.
- A handler that outlives the bound is logged, not waited for forever.

**websocket-u24**

## Endpoints and metrics without extra code (2026-11-11)

**Situation.** A platform team wants to know which socket paths and message types a service has,
which are used, and how many connections are open.

**In NestJS.** There is no list of gateway events at runtime beyond `DiscoveryService`, and
metrics come from a community package and code per gateway.

**What Leyyo offers.** `wsServer.mount` reports the path and every `@OnMessage` type on the hub
(`callEndpointTool` of `@leyyo/core`, `area: 'websocket'`, `role: 'server'`), each marked used at
its first connection or message. A hub attached after the mount reads them again from the server;
without a hub nothing is kept (2026-12-23). `wsMetrics` counts open connections and handled messages
(`websocket_messages_total`, by type and result) through the core's `metricFactory`.

**What it brings.**

- Unused message types show up in the hub without a log search.
- Metrics appear once a metrics package is plugged into the core; nothing to wire per gateway.
- A type no handler takes is counted as `unknown`, so a client cannot blow up the label set.

**websocket-u25**

## WebSocket APIs of API Gateway (planned, todo [2])

**Situation.** A service runs on AWS Lambda and still needs sockets.

**In NestJS.** Nothing is built in.

**What Leyyo plans.** `@leyyo/websocket-aws` on API Gateway WebSocket APIs: the connections live in
the gateway and the function only sees messages. Not available yet; it waits for an AWS account to
be built and tried on.

**websocket-u26**

## Socket.IO long polling (2026-12-23)

**Situation.** Some corporate proxies block WebSocket upgrades; Socket.IO falls back to long
polling there: plain GET and POST requests on the same path.

**In NestJS.** platform-socket.io supports long polling, as Socket.IO does: Engine.IO puts itself
in front of the HTTP server's listeners. Guards do not run for the handshake (a refusal is a
disconnect after the connection opened), and the origin is the `cors` option of the gateway, apart
from the CORS of the HTTP application.

**What Leyyo offers.** Long polling for `SocketIoProvider` when the setup names it; the websocket
transport alone stays the default.

```ts
SocketIoProvider.create()
  .socketIo({ transports: ['polling', 'websocket'] })
  .ws({ path: '/ws', allowedOrigins: ['https://app.example.com'] })
  .attach();
```

**What it brings.**

- The same handlers, rooms and answers; a connection that began on polling upgrades to websocket
  when the proxy lets it.
- It fails at start, with the reason, on an HTTP server that cannot hand plain requests on (a
  function platform), never at the first client.

**Why it is shaped this way.** Opt-in, because polling needs what the websocket transport does
not: the requests of one connection must reach the same pod, so several pods need sticky sessions
at the load balancer.

**websocket-u27** websocket-t212, websocket-t215, websocket-t218, websocket-t219

## Long polling behind the same door as the upgrade (2026-12-23)

**Situation.** A service checks who may connect: browsers of its own front end only, with a
token, and no client may flood it. A second way in (plain HTTP requests instead of an upgrade)
must not be a way around any of it.

**In NestJS.** The polling requests are Engine.IO's own: its `cors` and `allowRequest` options,
set apart from the gateway's guards and from what the upgrade is checked with.

**What Leyyo offers.** Every polling request passes the origin check of the upgrade
(`allowedOrigins`, else the same origin), also one that carries the session id of an open
connection; the request that opens a connection runs the security of the `@OnConnect` handlers
and a refusal is its HTTP answer (401 with its challenge), as for an upgrade; `maxPayloadBytes`
bounds a posted body (413), and the messages no poll has taken count against `maxBufferedBytes`.
A browser of an allowed origin gets the CORS headers it needs, from the same list.

**What it does not bring.** An authorization per poll: the session id is the secret of an open
connection, as on Socket.IO everywhere; the expiry of a token closes the connection as on the
websocket transport.

**websocket-u220** websocket-t213, websocket-t214, websocket-t216, websocket-t217

## A transport without an upgrade on an upgrade source of its own (2026-12-23)

**Situation.** A provider written by a team (or a test on a bare `node:http` server) serves a
library that also speaks plain HTTP, as Socket.IO's long polling does.

**In NestJS.** A custom adapter gets the platform's HTTP server and attaches whatever listeners
its library wants.

**What Leyyo offers.** `WsUpgradeSource` has an optional `addRawPath({ path, handle })` beside
`addUpgrade`: the plain requests of a path prefix, as `node:http` made them. The `http-server`
provider has it on `node:http` (`HttpServerProvider.addRawPath` of `@leyyo/server`); the ws server
wraps it as it wraps the upgrades, so a request that comes while the server closes is answered 503
and the registration is removed with the server. A source without it still fits, and a provider
that needs it says so at start.

```ts
const source: WsUpgradeSource = {
  addUpgrade: (upgrade) => upgrades.push(upgrade),
  addRawPath: (raw) => raws.push(raw), // raw.handle(request, response)
};
```

**websocket-u221** websocket-t212, websocket-t218

## Calling the routes through the socket (2026-11-26)

**Situation.** A dashboard keeps one WebSocket open for hours and calls a dozen routes a minute.
Each HTTP request pays its headers, its TLS round trips behind some proxies and its token check
again; the team would rather send the calls through the socket it already has, without writing
every route a second time as a message handler.

**In NestJS.** A gateway handler is a different thing from a controller route: the same use case
is written twice (a `@SubscribeMessage` and a `@Get`), with its own pipes and guards on each, or
the client keeps both a socket and an HTTP client.

**What Leyyo offers.** `wsLive({ calls: true })` of `@leyyo/websocket-live`, a plug of the server:
the `http` message runs a route through `httpServer.dispatch`, so its input pipeline, middleware,
security and rate limiters run as for a request; the answer is `{ status, headers, body }` with
`replyTo`.

```ts
WsLibProvider.create()
  .ws({ path: '/ws', plugs: [wsLive({ calls: true })] })
  .attach();
// client: { "type": "http", "id": "7", "data": { "method": "GET", "path": "/orders-api/users/7" } }
```

**What it brings.**

- One route, two transports; nothing is written twice.
- The caller is the connection (its `auth` message), never the message: a message may set only
  the allowed headers, the rules of a bulk entry (`virtualCallHeaders`).
- A connection that calls before it authenticated is closed (no token, no connection), and at the
  token's expiry the running calls get a short grace before the close.

**Why it is shaped this way.** A plug and not a change of the base package, so a WebSocket service
that does not use it behaves as before. Streams and files stay on HTTP: an answer through the
socket is one message (406, 415).

**websocket-u147** websocket-t127, websocket-t128, websocket-t129, websocket-t134

**websocket-d162** websocket-t127 — Sending `http` before `auth`: the connection is closed unanswered; authenticate first, then call.

**websocket-d163** websocket-t129 — `Authorization` or `Cookie` on a call's headers: refused; the caller is the connection, set by its `auth` message.

## Records that changed, told to the screens that show them (2026-11-26)

**Situation.** Several users look at the same list of customers. When one edits a record, the
others should see it without polling, but a push must never leak a field or a tenant's record to
someone who may not see it.

**In NestJS.** The application writes it: a gateway, an event listener per entity, rooms per
tenant, and a filter per receiver of what each one may see.

**What Leyyo offers.** `wsLive({ events })`: the lifecycle topics of an entity
(`user.record-updated`, ...) come from the hub on every pod; a client subscribes to declared
topics, a room per topic and tenant, refused with 403 when its caller may not list the entity
(`permissionCheck`). The event is thin, `{ id, revision }`; the client fetches the record with a
call, whose route applies the record and field rules.
The entity area writes a lifecycle event only for a reader; the mounted plug declares itself the
reader of its topics for the repositories of its process, and a service that writes the records
elsewhere declares it with `entities.hook({ lifecycle })`.

```ts
wsLive({
  events: {
    topics: {
      'user.record-updated': {
        permission: { action: 'list', resource: 'app.User' },
        isolation: ['tenant'],
      },
    },
    isolationOf: () => ({ tenant: asl.find(TENANT) }),
  },
});
```

**What it brings.**

- No polling, and no filtering per receiver: an event leaks nothing a call would not show.
- One name of an event on the broker and on the socket.
- The plug needs no import of `@leyyo/entity`.

**Why it is shaped this way.** A list of changed fields would name a field the receiver may not
see, so the event carries none; the revision lets the client skip events out of order.

**websocket-u148** websocket-t130, websocket-t131, websocket-t133

**websocket-d164** websocket-t130 — Subscribing to a topic `wsLive` does not declare, or without the permission to list its entity: refused (404, 403).

## Catching up after a reconnect (2026-11-26)

**Situation.** A phone loses its network for twenty seconds in a lift. When it connects again, the
screen must not stay silently out of date.

**In NestJS.** Nothing is built in; Socket.IO's connection state recovery replays packets only on
the same server and adapter.

**What Leyyo offers.** Every live event carries a `position`; `subscribe` with `since` replays the
events after it from a short buffer per room (`WS_LIVE_BUFFER_SIZE`, `WS_LIVE_BUFFER_MS`), on any
pod, or sends `resync` when the buffer no longer reaches back, and the client loads its screen
again. The front end takes the shapes from `@leyyo/websocket-types`.

**What it brings.**

- No silent gaps: either the missed events or a `resync`.
- The buffer is a cache: losing it (a pod restart) only costs a `resync`.

**Why it is shaped this way.** Every pod hears the same events, so each keeps its own buffer and a
client may resume anywhere; a store shared between pods would add a dependency to save a reload.

**websocket-u149** websocket-t126, websocket-t132, websocket-t121, websocket-t122

**websocket-d165** websocket-t132 — Subscribing again after a reconnect without `since`: the events sent meanwhile are lost silently; send the last `position` seen.

## The catalog of live events, in the documents and the endpoints (2026-11-26)

**Situation.** A front-end team builds on the live events of a service: which topics exist, who may
subscribe, what an event and a subscription look like. They should not read the service's code to
find out, and the central application should see that the service serves those topics.

**In NestJS.** A gateway's events are declared nowhere a tool reads; nestjs-asyncapi (a community
package) needs `@AsyncApiPub` / `@AsyncApiSub` next to every one, written a second time.

**What Leyyo offers.** `wsLive(...)` gives its `catalog`: the messages it takes (`http`,
`subscribe`, `unsubscribe`) and sends (every declared topic, `resync`) with the JSON Schemas of
`@leyyo/websocket-types`, each topic with its permission and isolation. The AsyncAPI document of
`@leyyo/doc-asyncapi` writes them on the server's `ws` channel, with the `auth` message, and the
server reports the plug's types and topics as call endpoints of its path.

**What it brings.**

- One declaration, the topics on the plug, feeds the subscription checks, the document and the hub.
- A front end sees each topic's permission and isolation before it subscribes.

**Why it is shaped this way.** The catalog is plain JSON on the plug, which the `ws` provider holds,
so leyyo/doc-mono reads it from the provider registry without importing Live, and Live never
imports the documents.

**websocket-u152** websocket-t150, websocket-t151, doc-t118, doc-t119

## A message contract shared with the front ends (2026-11-26)

**Situation.** A front end sends `orders.create` over the socket and listens to `orders.changed`.
Its developers retype the message names and the shapes of every input, answer and event by hand,
and a renamed type or a new field on the server breaks the screen only at run time.

**In NestJS.** `@SubscribeMessage('orders.create')` names an event in the gateway only; nothing
shares the set of events, their payloads or what the server emits with a client. Teams write a
shared interface file by hand, or use Socket.IO's typed `Server<ClientToServerEvents,
ServerToClientEvents>`, which types the emitter but not the answers of acknowledgements and binds
the types to Socket.IO.

**What Leyyo offers.** The service's types package declares the contract once, types only: the
literal of the message types, `WsMessages<OrderSocketType, { ... }>` (type to input and output)
and the map of what the server sends unasked, joined as `WsContract`. The backend's `@WsApi` class
declares the same messages with their DTOs, checked against that contract when the code compiles
(`@WsApi<OrderSocketContract>({ types: OrderSocketTypeItems, sends: { ... } })`); the
`@WsController` extends it, and the server does not start when a method is missing or serves
another type, input or output. A front end types its own client with `WsContractSocket`:
`socket.send('orders.create', input)` gives the answer's type, and a wrong type or input does not
compile.

**What it brings.**

- One list of types and one map of shapes, used by the server, the front ends and the AsyncAPI
  document (which writes the `sends` as `send` operations).
- Drift is caught early: in the compiler (the literal against the maps, `sends` against the
  contract), at start (the controller against the class), never by a user.
- It works on plain WebSocket and on Socket.IO alike; the front end keeps its own client.

**Why it is shaped this way.** It follows `@HttpApi`: a class the controller extends, its methods
the declarations. A front end never runs Leyyo code (the leyyo `web` rule), so its side is types
only, in the types package, and `@leyyo/websocket-types` holds the generic helpers. The start check
is stricter than HTTP's editor check, since a socket has no route table a client could read to find
a missing message.

**websocket-u160** websocket-t153, websocket-t154, websocket-t155, websocket-t156, websocket-t157, websocket-t158, websocket-t159, doc-t121

**websocket-d166** websocket-t156, websocket-t157 — A controller that misses or changes a method of its `@WsApi` contract: the start fails, not the first message.

## A rarely used message handler loaded on its first message (2026-11-27)

**Situation.** A dashboard's socket takes a dozen message types. One of them, `reports.build`,
is handled by a heavy class that pulls in a report engine and its templates; a user asks for it a
few times a week. Every pod imports that class at start and keeps it in memory, and a cold start
pays its import every time.

**In NestJS.** A gateway is a provider found by the module graph at start, so its class and its
imports load with the module. `LazyModuleLoader` loads a module on demand, but only from code that
calls it; the team either keeps the gateway eager or writes a thin `@SubscribeMessage` handler that
loads the heavy module by hand and answers its failure itself.

**What Leyyo offers.** `wsServer.lazy('velo.reports.ReportSocket', { types: ['reports.build'] })`
declares the controller by the FQN of its class, an entry of a unit. Its types are routed,
checked against the other controllers and the plugs, and reported on the hub from the start; the
class is imported on the first message of one of them, once, shared by the messages that arrive
together, and not on a connection, which nearly every pod gets right after its start. An FQN that
no unit lists stops the start. A load that fails answers that message with the hidden 500; the
connection stays open and the next message loads again. With `isAuthRequired` a connection that
has not authenticated never triggers a load.

```ts
export const reportsUnit = defineUnit('velo.reports.ReportsUnit', {
  entries: { 'velo.reports.ReportSocket': () => import('./report.socket.ts') },
});

wsServer.lazy('velo.reports.ReportSocket', { types: ['reports.build'] });
```

**What it brings.**

- A pod whose users never ask for the message never loads the class; the cold start skips its
  import.
- A typo in the FQN, or a type another controller takes, fails the start, not the first message.
- A broken module costs the answers of its messages, never the connections.

**Why it is shaped this way.** A lazy class takes only `@OnMessage` methods: the connection
handlers run for every connection and decide at start how connections are secured. The transport
library still loads at start, since `native` is used before any connection and the upgrade would
turn async.

**websocket-u177** websocket-t174, websocket-t175, websocket-t176

## A WebSocket provider on an upgrade source of its own (2026-11-28)

**Situation.** A team writes a provider of its own: for a host that is not the `http-server`
provider (a bare `node:http` server in a test, a runtime with fetch-style requests), or to try a
library Leyyo has no provider for. Its handshake (path, query, headers, the caller's address) must
come out exactly as the built-in providers make it, because security, rate limits and the call
fields read it.

**In NestJS.** A custom adapter implements `WebSocketAdapter` (often by extending
`AbstractWsAdapter`) and receives the platform's HTTP server; reading the request of a connection
is left to each adapter and its library.

**What Leyyo offers.** `WsProvider.start` takes a `WsUpgradeSource`, anything with
`addUpgrade(upgrade)`; the `http-server` provider is one. `handshakeOf` builds the handshake from
a `WsUpgradeRequest` (`url`, `headers`, `remoteAddress`), the parts a Node.js request and a fetch
`Request` both have.

```ts
const source: WsUpgradeSource = { addUpgrade: (upgrade) => upgrades.push(upgrade) };
ws.start(source, '/edge/ws', sessions);

handshakeOf({ url: 'https://shop.test/shop/ws?room=a', headers: { Origin: 'https://shop.test' } });
// { path: '/shop/ws', query: { room: 'a' }, headers: { origin: 'https://shop.test' } }
```

**What it brings.**

- A provider can be started and tested without an HTTP server provider.
- One handshake for every provider: header names in lower case, repeated headers joined, `ip` and
  `peer` only from the connection's address, never from `X-Forwarded-For`.

**Why it is shaped this way.** The provider needs only the upgrades of its path and three parts
of the request; taking the whole `HttpServerProvider` or a Node.js `IncomingMessage` would tie
every provider to `node:http`.

**websocket-u180** websocket-t178, websocket-t179

## The handlers of the application, not of the process (2026-11-28)

**Situation.** A test starts an application with its own `classes`: the orders socket and the
server host. The test file also imports another socket controller, which takes the same message
type for another test. Mounting every controller defined in the process would fail the start on
the duplicate type, or serve a handler the application never listed.

**In NestJS.** A gateway is served when its module is imported into the testing module; a
gateway outside the module graph is not, so the module graph decides.

**What Leyyo offers.** `WsServerHost` mounts the `@WsController` classes of its application's
container (`containerOf(this)`), and lazy controllers load into that container, as the HTTP
server, the broker listeners and the scheduler do. `wsServer.mount({ container })` and
`wsServer.mount({ controllers })` choose the same way by hand; `wsServer.mount()` takes the global
container.

```ts
const lifecycle = testTool.lifecycle([WsServerHost, OrderSocket]);
await lifecycle.start();
wsServer.types; // ['orders.create']: the other socket of the file is not mounted
```

**What it brings.**

- Two applications, or two tests, in one process serve only their own handlers.
- The overrides of a test container reach the handlers, lazy ones included.
- A server attached after the host mounted (2026-12-23, record-39): an application without
  controllers (it only sends, or Live takes its messages) that attaches its `ws` provider inside
  a ready hook after the host's, or while it runs, used to get nothing, silently: no upgrade, no
  health check, no relay. The host now mounts it in the attach, with the same container, checks
  it, starts its relay at `serve` (at once when the application already runs) and closes it at
  the drain; a mount that cannot work (no HTTP server) fails at the attach line.

**websocket-u182** websocket-t181, websocket-t222 … websocket-t227

## Notifications of the records on the user's open sockets (2026-12-18)

**Situation.** An order is shipped and the customer, who has the shop open in two tabs, should see
it at once. The record hook of the order sends an `OrderShipped` notification of `@leyyo/entity`
through the outbox; something has to put each delivery for the socket channel on the customer's
connections, whichever pod holds them.

**In NestJS.** The gateway's server is injected into a notification service written by hand, which
emits to a room per user; across pods it needs the Redis adapter, and the link to the commit of
the record is the application's own.

**What Leyyo offers.** `WsNotificationChannel` of `@leyyo/websocket/notification` is the
`websocket` channel of `notifier`: `notifier.use(new WsNotificationChannel())`. A delivery goes to
the room of its recipient (`users.<id>`, the room the `@OnAuthenticate` handler joins; `roomOf`
for another) through `wsServer.toRoom`, so the relay carries it to every pod. The client gets a
`notification` message with the delivery's id, the notification's name and what it renders for
the channel. `@leyyo/entity` is an optional peer.

**What it brings.**

- Every open socket of the user gets it, on any pod; the same id lets a client drop a delivery the
  outbox handed over twice.
- A user with no open socket gets nothing and nothing waits: the inbox channel keeps what must not
  be missed.

**websocket-u211** websocket-t207, websocket-t208, websocket-t209

## Closing the live pages of a person who was signed out (2026-12-26)

**Situation.** A user is signed out everywhere, but a page that is open keeps its WebSocket and goes
on getting live data until the browser is closed.

**In NestJS.** The team joins each socket to a room of its user and calls
`server.in(room).disconnectSockets()`; a socket that joined no room stays open, and on `ws` there
are no rooms.

**What Leyyo offers.** `userSignOut.everywhere(userId)` closes them on every pod; the server knows
the user of each connection from `caller.userId`.

**What it brings.**

- Nothing to join or to remember in a handler.
- A connection that was opening at that moment is closed too.
- When the other pods cannot be reached, the call says so instead of looking done.

**websocket-u271** websocket-t267, websocket-t268, websocket-t269, websocket-t270

## A stolen session stops getting live data (2026-12-30, todo websocket-272)

**Situation.** Security finds a stolen session and revokes it in the central application. The next
request is refused, but the page the thief has open keeps its WebSocket and goes on getting orders.

**In NestJS.** A guard runs on incoming messages only. To cut the pushes the team keeps a map from
session to socket on every pod, and a channel of its own to tell them.

**What Leyyo offers.** The revocation closes the connections of that session, or of that one token,
on every pod. The other devices of the user stay.

**What it brings.**

- Nothing to write: `@Authenticate` on the connect handler or an `auth` message is enough.
- A connection that is opening at that moment is closed too.
- A client that renewed its token is not cut because of the old one.

**websocket-u278** websocket-t273, websocket-t274, websocket-t275, websocket-t276, websocket-t277

## At parity with NestJS

Some features work about as well in Nest, natively or with a well-known package, and need no story
of their own:

- Gateways on ws and on Socket.IO on the HTTP port, with per-message pipes, validation and guards.
- Rooms on Socket.IO, and Socket.IO across pods with `@socket.io/redis-adapter`.
- `@OnConnect` and `@OnDisconnect` and Nest's `handleConnection` and `handleDisconnect`.
- Heartbeats and the payload size limit, as options of the libraries.

**websocket-u29**
