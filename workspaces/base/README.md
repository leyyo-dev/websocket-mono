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
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 websocket
🟩 ws
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/websocket

The Leyyo WebSocket server for Node.js: the `ws` area (`WsProvider`, `WsSetup`), the message
handlers and the server. Every call writes `wsCall.path`, `wsCall.connectionId` and
`wsCall.event` into its context. Connections come in on the port of the `http-server` provider of
`@leyyo/server`. Attach one provider of the area: `@leyyo/websocket-ws` or
`@leyyo/websocket-socketio`.

```ts
@WsController()
export class OrderSocket {
  @OnConnect()
  joined(_input: undefined, ctx: HandlerContext): void {
    ctx.get(WS_CONNECTION).join('orders');
  }

  @OnMessage('orders.create')
  @Input(CreateOrder)
  @Output(Order)
  create(input: CreateOrder): Promise<Order> { ... }
}

wsServer.toRoom('orders', 'orders.changed', order);
```

`WsServerHost` mounts the handlers when the application gets ready and closes the connections
when it drains. It mounts only the controllers of the application it runs in: the `@WsController`
classes its container sees, never every controller defined in the process, and its lazy
controllers load into that container (websocket-t181). An application that lists its own `classes` (a test
lifecycle, `testTool.lifecycle([...])`, too) lists its controllers there; a controller that is
only imported is not served, which an application on the global container (`bootstrap` without
`classes`) never notices. A hand mount chooses the same way: `wsServer.mount({ controllers })`
mounts the given classes, `wsServer.mount({ container })` the controllers of that container, and
`wsServer.mount()` those of the global container. It registers a non-critical health check, `websocket-<name>` (the provider's name),
through `healthChecks` of `@leyyo/core`: it fails with `WsServerUnavailableError` while no server
takes connections (not mounted, or closing) and with `WsRelayUnavailableError` while a relay is set
up but has not started (broadcasts and room messages reach only this pod meanwhile). Providers run the shared tests of `@leyyo/websocket-testing` (`wsSuite`).

Attach the server before the application starts, or in a bootstrap hook: the host mounts at
`ready` and finds it. A server attached later (inside a ready hook that runs after the host's, or
while the application runs) joins as it is attached: it is mounted on the HTTP server with the
host's container, gets its health check, and its relay starts at `serve`, or at once when the
application already runs (a relay that is refused then is logged as an error). What the mount
refuses, such as a missing HTTP server, is thrown by that `attach()`. Such an application has no
`@WsController` classes: with controllers and no server the start had already failed
(`leyyo.websocket.no-server`).

## Message contract

`@WsApi` shares a service's plain WebSocket messages with its front ends the way `@HttpApi`
shares its routes: an abstract class whose methods are `@OnMessage` with `@Input` and `@Output`,
and `sends`, the messages the server sends unasked with the type of their data. A `@WsController`
extends it and overrides every method; `wsServer.mount` refuses to start when the controller does
not serve it as declared:

| Key                               | When                                                                        |
| --------------------------------- | --------------------------------------------------------------------------- |
| `leyyo.websocket.contract-method` | a method of the contract is not overridden                                  |
| `leyyo.websocket.contract-type`   | an override takes another type (its own `@OnMessage`)                       |
| `leyyo.websocket.contract-io`     | an override declares another `@Input` or `@Output`                          |
| `leyyo.websocket.contract-types`  | the contract's `@OnMessage` types are not its `types` (the literal)         |
| `leyyo.websocket.invalid-type`    | a type of `types` or `sends` is not dotted kebab-case, is reserved or twice |

The type parameter (`@WsApi<OrderSocketContract>(...)`) checks `types` and `sends` against the
contract of the service's types package when the code compiles: `sends` names every type the
contract sends, no other. A body of a contract method is `messageContract(...)`, which throws
`leyyo.websocket.not-implemented` if it ever runs. A controller without a contract is not touched,
and a contract controller may take more types of its own. The AsyncAPI document of
`@leyyo/doc-asyncapi` writes the contract's `sends` as `send` operations.

The service's types package (`@acme/orders-types`) holds the literal of the types and the two
maps, types only:

```ts
// order-socket-type.ts
// leyyo-define:literal
const ITEMS = ['orders.create', 'orders.count'] as const;
export type OrderSocketType = (typeof ITEMS)[number];
export const OrderSocketTypeItems: readonly [OrderSocketType, ...OrderSocketType[]] = ITEMS;

// order-socket.ts
import type { WsContract, WsMessages } from '@leyyo/websocket-types';

export type OrderSocketMessages = WsMessages<
  OrderSocketType,
  {
    'orders.create': { input: CreateOrder; output: Order };
    'orders.count': { input: undefined; output: number };
  }
>;

export interface OrderSocketSends {
  'orders.changed': OrderChanged;
}

export type OrderSocketContract = WsContract<OrderSocketMessages, OrderSocketSends>;
```

`WsMessages` refuses a type of the literal without its spec and a spec of a type the literal does
not list. The backend's contract (`@acme/orders-contracts`, runtime code for backends only) is a
class with `@WsApi`, its DTOs implementing the interfaces of the types package:

```ts
@WsApi<OrderSocketContract>({
  types: OrderSocketTypeItems,
  sends: { 'orders.changed': OrderChangedDto },
})
export class OrderSocketApi {
  @OnMessage('orders.create')
  @Input(CreateOrderDto)
  @Output(OrderDto)
  create(input: CreateOrderDto): Promise<OrderDto> {
    return messageContract(input);
  }

  @OnMessage('orders.count')
  @NoInput()
  @Output('integer')
  count(): Promise<number> {
    return messageContract();
  }
}
```

The service's controller extends it and overrides every method:

```ts
@WsController()
@Authenticate()
export class OrderSocket extends OrderSocketApi {
  private readonly _orders = inject(OrderService);

  override create(input: CreateOrderDto): Promise<OrderDto> {
    return this._orders.create(input);
  }

  override count(): Promise<number> {
    return this._orders.count();
  }
}

await wsServer.toRoom('orders', 'orders.changed', { id: order.id, revision: order.revision });
```

A front end loads only `@acme/orders-types` and `@leyyo/websocket-types` and implements
`WsContractSocket` on its own client once (a sketch on the browser's `WebSocket`):

```ts
import type { OrderSocketContract } from '@acme/orders-types';
import type {
  WsContractSocket,
  WsDownFrame,
  WsErrorData,
  WsInputArgs,
  WsMessageType,
  WsOutput,
  WsSent,
  WsSentType,
} from '@leyyo/websocket-types';

class OrderSocketClient implements WsContractSocket<OrderSocketContract> {
  private _next = 0;
  private readonly _waiting = new Map<string, (frame: WsDownFrame<OrderSocketContract>) => void>();
  private readonly _listeners = new Map<string, Set<(data: unknown) => void>>();

  constructor(private readonly _socket: WebSocket) {
    _socket.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data)) as WsDownFrame<OrderSocketContract>;
      if ('replyTo' in frame && frame.replyTo !== undefined) {
        this._waiting.get(frame.replyTo)?.(frame);
      } else {
        this._listeners.get(frame.type)?.forEach((l) => l(frame.data));
      }
    });
  }

  send<T extends WsMessageType<OrderSocketContract>>(
    type: T,
    ...input: WsInputArgs<OrderSocketContract, T>
  ): Promise<WsOutput<OrderSocketContract, T>> {
    const id = String(++this._next);
    return new Promise((resolve, reject) => {
      this._waiting.set(id, (frame) => {
        this._waiting.delete(id);
        if (frame.type === 'error') {
          reject(frame.data as WsErrorData); // told apart by `name`; `status` as over HTTP
        } else {
          resolve(frame.data as WsOutput<OrderSocketContract, T>);
        }
      });
      this._socket.send(JSON.stringify({ type, id, data: input[0] }));
    });
  }

  on<T extends WsSentType<OrderSocketContract>>(
    type: T,
    listener: (data: WsSent<OrderSocketContract, T>) => void,
  ): () => void {
    const listeners = this._listeners.get(type) ?? new Set();
    this._listeners.set(type, listeners);
    const each = (data: unknown): void => listener(data as WsSent<OrderSocketContract, T>);
    listeners.add(each);
    return () => listeners.delete(each);
  }
}

const socket = new OrderSocketClient(new WebSocket('wss://api.acme.test/orders-api/ws'));
const order = await socket.send('orders.create', { title: 'Pens' }); // Order
const count = await socket.send('orders.count'); // number
socket.on('orders.changed', (data) => reload(data.id)); // data: OrderChanged
// socket.send('orders.create', { id: '1' }) and socket.send('orders.drop') fail to compile
```

## Authentication

Credentials never travel in the URL (no `?--authorization=` in the query: URLs end up in access
logs), and a browser cannot set headers on a WebSocket (websocket-t184). A client authenticates with its first
message after the upgrade instead, the reserved `auth` message:

```jsonc
{ "type": "auth", "id": "1", "data": { "authorization": "Bearer ..." } }   // client → server
{ "type": "auth", "replyTo": "1", "data": true }                            // it passed
{ "type": "error", "replyTo": "1", "data": { "name": "...", "message": "..." } } // it did not
```

The `@OnAuthenticate` handlers of the controllers verify it: the application puts its security
middleware on one (`@Authenticate()` of `@leyyo/security`, `@CheckIssuer`, ...), which reads the
message's credentials as `CALL_REQUEST` of `@leyyo/core`. When every handler passes, the
credentials replace those headers of the connection (only the headers of `credentialHeaders` of
`.ws(...)`, `['authorization']` by default, as texts; anything else is
`InvalidCredentialsMessageError`), the connection is authenticated
(`ctx.get(WS_CONNECTION).isAuthenticated`) and the answer is `true`. A message of another shape
is answered with its error and the connection keeps what it had. A handler that refuses (401 for
a bad token) is answered with its error, then the connection is closed (`WS_AUTH_CLOSE_CODE`,
`authentication rejected`): the refused handler ran in the connection's context and may have left
a part of the new identity there; the client connects again with a good token. The handler runs in the
connection's context, so the values it sets (the user) reach every later message; it is also the
place to act once the connection authenticated (join the user's room). Without an
`@OnAuthenticate` handler the server takes no `auth` message (`MessageNotFoundError`).

```ts
@WsController()
export class OrderSocket {
  @OnAuthenticate()
  @Authenticate()
  authenticated(_input: undefined, ctx: HandlerContext): void {
    const connection = ctx.get(WS_CONNECTION);
    if (!connection.isAuthenticated) {
      connection.join(`users.${String(ctx.get(AUTH_CLAIMS)['sub'])}`);
    }
  }

  @OnMessage('orders.create')
  @Authenticate()
  @HasPermission('orders:create')
  create(input: CreateOrder): Promise<Order> { ... }
}
```

A credential is still verified for each message that asks for it (`@Authenticate` on the
message): a token revoked while the connection is open is refused (401) from that message on. When
the verified claims (`AUTH_CLAIMS`) carry `exp`, as a JWT's do, the connection is closed then
(`WS_AUTH_CLOSE_CODE`, 1008 by default, `credentials expired`). Before it expires the client sends the new token in another `auth`
message: the `@OnAuthenticate` handlers run again (`isAuthenticated` is `true` then) and the
connection lives until the new `exp`.

A client need not wait for the answer of its `auth` before it sends more: messages that come
while the `auth` is being verified wait for it, in arrival order (all but `ping`, also those of a
plug such as `@leyyo/websocket-live`).

```jsonc
{ "type": "auth", "id": "1", "data": { "authorization": "Bearer ..." } }   // sent together,
{ "type": "orders.feed", "id": "2" }                                       // without waiting
{ "type": "auth", "replyTo": "1", "data": true }                            // the auth first,
{ "type": "orders.feed", "replyTo": "2", "data": { ... } }                  // then what waited
```

- When the `auth` passes, its answer goes out first and the waiting messages run in arrival
  order, before any later one.
- When a handler refuses it, or the deadline (`authTimeoutMs`) passes meanwhile, each waiting
  message is answered with `UnauthenticatedConnectionError` (401) and the connection is closed.
- A message sent with no `auth` before it is refused at once (with `isAuthRequired`); nothing
  waits for an `auth` that was never sent.
- One connection may have `maxAuthWaitMessages` messages (16) and `maxAuthWaitBytes` bytes of
  their data (`maxPayloadBytes`, 1 MB) waiting. One more is answered at once with
  `AuthWaitFullError` (429, `params.bound`: `messages` or `bytes`) and not kept: send it again
  after the answer of the `auth`. A waiting message counts as running, so keep
  `maxAuthWaitMessages` below `maxMessagesInFlight`.
- A connection that closes while messages wait keeps none of them.
- A second `auth` sent before the first was answered is verified on its own, as ever; the wait
  ends with the first that passes or is refused.

Two settings of `.ws(...)` close the door to connections that never authenticate; both are off by
default, and the setup wins over the environment (`WsConfig`). A third picks the close code of a
connection closed for its credentials:

| Option           | Environment           | Default | Meaning                                                                                                                                                                                                     |
| ---------------- | --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isAuthRequired` | `WS_IS_AUTH_REQUIRED` | on      | until the connection authenticated, every message but `auth` and `ping` is answered with `UnauthenticatedConnectionError` (401), and no send, broadcast or room message reaches it                          |
| `authTimeoutMs`  | `WS_AUTH_TIMEOUT_MS`  | 10 000  | a connection that has not authenticated within it is closed (`authCloseCode`); `0` waits without end                                                                                                        |
| `authCloseCode`  | `WS_AUTH_CLOSE_CODE`  | `1008`  | the close code of the auth deadline, the token's expiry and Live's call before `auth`: 1008, or 3000-4999 (4401) so clients tell a token problem from any other close; opt-in. Socket.IO has no close codes |

**Behaviour change (2026-12-25, nvl-1075):** a connection must authenticate by default. While
neither the setup nor `WS_IS_AUTH_REQUIRED` / `WS_AUTH_TIMEOUT_MS` says otherwise, a server with
an `@OnAuthenticate` handler refuses every message but `auth` and `ping` until it passes and closes
a connection that has not authenticated within 10 s; before, both were off. A server with no
`@OnAuthenticate` handler has nothing to authenticate with and stays public; stated without one,
the start stops (`leyyo.websocket.no-authenticate`). A server that serves anonymous connections on
purpose next to an `@OnAuthenticate` handler states it: `.ws({ isAuthRequired: false })` or
`WS_IS_AUTH_REQUIRED=false` (then without a deadline unless `authTimeoutMs` is given).

The bounds of the messages that wait for a pending `auth` are options of `.ws(...)` only, like
the other limits of a connection:

| Option                | Default           | Meaning                                                                                                                                  |
| --------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `maxAuthWaitMessages` | 16                | messages of one connection that may wait for its pending `auth`; one more is answered with `AuthWaitFullError` (429); `0` lets none wait |
| `maxAuthWaitBytes`    | `maxPayloadBytes` | bytes of data they may hold together (as JSON); a message that would pass it is answered with `AuthWaitFullError` (429)                  |

A value that is not a whole number of 0 or more fails the setup (`leyyo.websocket.invalid-auth-wait`).

Either needs an `@OnAuthenticate` handler (`leyyo.websocket.no-authenticate` at mount otherwise).
`@OnConnect` runs at the upgrade, before any `auth` message, with the upgrade request only: leave
`@Authenticate` off it and authenticate in `@OnAuthenticate`. When a security middleware on an
`@OnConnect` handler verified the upgrade's credentials anyway, the connection is closed when its
claims expire (`exp`), as after an `auth` message. A failing `@OnConnect` closes the
connection (1008); until the `@OnConnect` handlers passed, no send, broadcast or room message
reaches the connection.

The upgrade request is the caller's request of every message (`CALL_REQUEST` of `@leyyo/core`):
its headers, its query and the socket's address as both `ip` and `peer`. A client's
`X-Forwarded-For` never changes `peer`, which `@leyyo/caller-ip` (rate limits `by: 'ip'`, address
lists, geo) and the trusted gateways of `@leyyo/caller-gateway` read (websocket-t169).

The caller middleware run for each message too:
`@CallerLanguage` of `@leyyo/caller-language` sets the language from the `Accept-Language` of the
upgrade request, so the errors of a handler come in it: the tag the language policy of leyyo/core
accepted (`pt` by default, `pt-BR` with texts of their own once `@leyyo/i18n-locale` is attached).
An answer names the locale of its texts in `language` (`{ data, language }`, `{ error, language }`;
a frame of the ws provider carries it next to `data`), by the rule every Leyyo transport follows
for `Content-Language`: only when the answer carries such texts, an error whose message the error
texts wrote (the process has error texts, the error is not the hidden `leyyo.core.InternalError`, `HIDDEN_ERROR_NAME` of `@leyyo/core`) or data of a
message whose middleware set a language (`callLanguage.given`); a message whose caller asked for
nothing the service speaks gets none. An error sent unasked (a message without `id`) carries
none. A type no handler takes runs the
application's `ws` enrichers (`pipeline.use(...)`, or the `pipeline` of `wsServer.mount`) before
its `MessageNotFoundError`, which then comes in the same language. Leave `@Authenticate` off `@OnDisconnect`: it runs after the client left,
when its token may have expired.

Browsers connect only from the same origin (the upgrade's `Host`) unless `allowedOrigins` of
`.ws(...)` lists theirs; the upgrade's W3C `baggage` header is read only from a trusted caller
(the transport's own setting wins, `isBaggageTrusted: true`; without one
`PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides, none by default). `maxConnections` caps the
open connections of this pod (an upgrade beyond it is refused with 503) and `maxConnectionsPerPeer`
those of one address (429, `PeerConnectionsFullError`); both are off by default. The address is the
socket's (`peer`), so behind a proxy or a gateway, where every client has the proxy's, limit there
instead (websocket-t246, websocket-t247). A connection with more than `maxMessagesInFlight` (32) messages running
at once is closed (1008), so is one that sends more than `messageRate` allows (`{ limit, windowMs }`, a
fixed window per connection; none by default), and one with more than `maxBufferedBytes` (4 MB) waiting to go out
(a client that reads slower than it is sent to) is closed (1013) instead of being buffered
without end. Once this side closed a connection (a limit, its credentials, a handler's `close`), no message of
it is handled any more, though a client that ignores the close can hold its socket for up to 30 s
(websocket-t249, websocket-t253; **Behaviour change (2026-12-25):** its messages were handled until
the socket was gone). A shutdown stops taking messages, waits for the handlers still running (messages,
then the `@OnDisconnect` handlers of the closed connections) at most `drainTimeoutMs` (10 seconds)
in all, closes every connection with 1001 and waits at most `closeTimeoutMs` (5 seconds) for the
close handshakes; the connections still open after it are cut. The relay is stopped first,
within the same `drainTimeoutMs`: one that fails to stop is logged, one that does not stop in time
is logged and left behind, and the rest still closes. A handler (a message, `@OnConnect` or
`@OnDisconnect` handler) may close the server itself (`await wsServer.close()`): the close waits
for every other handler, never for the one that called it, which waits for the close (websocket-t73).

The outgoing calls of a handler that are given no signal (an `HttpClient` of `@leyyo/http`, whatever
reads `callSignal` of `@leyyo/core`) end with `ClientGoneError` of `@leyyo/server` when the client
goes away before the handler ended, as over HTTP; so does its `ctx.signal`, and a plug has it as
`message.signal`. This holds for `@OnMessage`, `@OnConnect` and `@OnAuthenticate`; an
`@OnDisconnect` handler runs because the client left, so its calls go out. A connection this side
closes cuts nothing: not a stop of the server (1001), also past `drainTimeoutMs`, so a deploy never
ends a payment in flight, nor a limit, expired credentials or a handler's own `close`. A handler
still running after the drain is left behind: its call goes on until it answers or the process
ends. Work that must outlive its client belongs in a job (`@leyyo/queue`); a single call is kept by
a signal of its own (websocket-t262 to websocket-t266).
**Behaviour change (2026-12-25):** before, the calls ran on after the client had left.

**Signing a user out.** `await userSignOut.everywhere(userId)` of `@leyyo/caller` ends the user's
sessions, then closes the user's open connections (`WS_AUTH_CLOSE_CODE`, `signed out`) on every pod
through the relay (websocket-t267, websocket-t269). A connection belongs to the `caller.userId` that
its `@OnConnect` or `@OnAuthenticate` handlers set, as `@Authenticate` does; nothing has to be
joined or kept. One that is just opening is closed too (websocket-t268). `wsServer.disconnectUser(userId)`
closes the connections alone, but then the client connects again.

- With several pods and no relay only the connections of the pod that runs the call are closed.
- With a relay that has not started the call fails (`WsRelayUnavailableError`) after this pod closed
  its own; call it again (websocket-t270). The relay delivers at most once: a pod cut off from
  pub/sub at that moment keeps its connections until their credentials expire.

**A revoked session or token.** When the central application revokes one (`revocations` of
`@leyyo/security`, `SECURITY_CAN_REVOKE_FROM_HUB`), every pod closes the connections it opened
(`WS_AUTH_CLOSE_CODE`, `credentials revoked`), so no push reaches it any more (websocket-t273). The
connection knows its session from `caller.sessionId` and its token from the `jti` of the claims
`@Authenticate` verified; a client that sent a new token in an `auth` message stays when only the
old one is revoked (websocket-t275). No relay is needed: every pod hears the revocation itself.

- One that is just opening, or whose handler runs, is closed after it (websocket-t274).
- A connection without verified credentials has neither, and stays.
- Revoking the grants of a user (`grants`) closes nothing: the next check loads them again.
- An application that ends sessions itself reports them on every pod:
  `revocationSignal.report({ kind: 'session', id })` of `@leyyo/core`.

A relay (`relay` of `.ws(...)`) is started right after the handlers are mounted. One that cannot
start (its pub/sub connection is down) does not stop the start: it is logged and tried again with
a growing wait (1 s doubled up to 30 s, spread by ±20 % through `@leyyo/util-retry`, planned on `backgroundWork` of `@leyyo/core`; the stop of the application does not wait for a try of a relay it would only stop again) until it starts or the server closes, and meanwhile
`broadcast` and `toRoom` reach only this pod's connections, with a warning at most once a minute (websocket-t58).
A relay set up wrong (a `DeveloperError` from its start) fails the start and is not tried again.

Plugs (`plugs` of `.ws(...)`, a `WsPlug` each) take messages of their own types beside the
handlers, such as the calls and events of `@leyyo/websocket-live`. A plug's types are free
(`leyyo.websocket.plug-type-taken` for a type of a handler or of another plug), its messages reach
it before the check of `isAuthRequired`, it may deliver to a room of this pod
(`WsPlugHost.deliver`, with envelope fields such as a live event's `position`), and with its
`expiryGraceMs` an expired connection takes no new message and closes once its running ones ended
or the grace is over. A plug may give a `catalog` (`WsPlugCatalog`: the messages it `takes` and
`sends`, with the JSON Schemas of their data, `isTopic` for a type clients subscribe to, `details`
for the documents); the AsyncAPI document of `@leyyo/doc-asyncapi` reads it from `plugs` of the
provider. A server without plugs works as before.

### Credentials on the upgrade

A client that can set headers (a service, a mobile app, a browser sending its cookie) may bring
its credentials with the upgrade request. The security middleware of the `@OnConnect` handlers
(`@Authenticate()` and the other middleware tagged `security`) then runs **before** the upgrade is
accepted, on both providers (websocket-167): credentials that do not pass refuse the upgrade with
the status of HTTP and its body, `401` with the `WWW-Authenticate` challenge, `403` for a
permission, so the client learns of it as of any refused request, and no connection, connect
handler or metric is made for it. When they pass, the upgrade is accepted and the connect handlers
run on the connection as before (their security again, in the connection's context). Only the
enrichers and the security checks run before the upgrade; the other checks, the interceptors and
the handler run on the connection. A token in the query is never read.

Authentication by the first message is not concerned: its `@OnConnect` handlers carry no security
middleware (`@Public`), and its refusals stay closes (`WS_AUTH_CLOSE_CODE`), the only answer a
browser can read of a WebSocket.

## Handlers without security

Every `@OnMessage` handler says who may send its messages: a security middleware (a decorator of
`@leyyo/security` such as `@Authenticate()` on the handler or its controller, or one the app uses
for the `ws` context), connections that must authenticate first (`isAuthRequired` with a security
middleware on an `@OnAuthenticate` handler, or an `@OnConnect` handler with one), or `@Public()` for
a message open to everyone.
`wsServer.mount` warns of every handler that says none of them
(`leyyo.websocket.handler.unsecured`, also written to `.TODO.md` on a developer machine). In
production and staging (`DEPLOY_ENV`, else `NODE_ENV`; an unstated environment is production) such
a handler is closed: its messages are answered with a developer error
(`leyyo.websocket.unsecured-handler`, the hidden `leyyo.core.InternalError` to the client; an `error` frame for
a message without `id`) and the log names it. `WS_SHOULD_CLOSE_UNSECURED_HANDLERS=false` (on by
default) keeps it open there too, with the warning only;
`@Suppress('leyyo.websocket.handler.unsecured', reason)` on the handler silences the warning and
keeps it open. The
`@OnConnect`, `@OnAuthenticate` and `@OnDisconnect` handlers are not checked.

**Behaviour change (2026-12-25):** the check asks every controller, whatever its name or its file: a class whose
FQN starts with `leyyo.` was left out before, so one of the application passed unchecked (websocket-t255). No
package of Leyyo ships a controller that needs the exception.

`isAuthRequired` alone secures nothing: an `@OnAuthenticate` handler that checks nothing lets every
connection in. When none of them has a security decorator, the server starts with the developer
warning `leyyo.websocket.authenticate.unsecured`, and each message handler is checked on its own. A
handler that verifies the credentials in its body (and throws when they are wrong) says so, and
secures the connections as before (websocket-t243, websocket-t244):

```ts
@OnAuthenticate()
@Suppress('leyyo.websocket.authenticate.unsecured', 'verifies the token of the device itself')
async authenticated(_input: undefined, ctx: HandlerContext): Promise<void> { ... }
```

**Behaviour change (2026-12-25):** `isAuthRequired` used to count as the security of every handler.
A service that authenticates by hand adds the `@Suppress` above; without it, its message handlers
that have no security of their own are closed in production and staging.

Security on the handlers does not cover what the server sends: while nothing requires a connection
to authenticate, `broadcast` reaches every open connection. The first broadcast of such a server is
the developer warning `leyyo.websocket.broadcast.unauthenticated` (websocket-t245): turn
`isAuthRequired` on, or send private data to a room.

## Lazy controllers

A class of `@WsController` is imported at start, since its decorators must run for it to be known.
A controller whose messages are rare and whose class is heavy (a report builder, an export, a large
library) need not be in memory on every pod until one of its messages comes. A lazy controller is
declared by the FQN of its class with `wsServer.lazy(entry, options)` and found through a unit of
`@leyyo/core` (`defineUnit`, the catalog): its message types are routed to it from the start, and
its file is imported only when the first message of one of them comes. Not the first connection:
nearly every connection comes right after the start, so it would load the class on every pod at
once.

```ts
// report.socket.ts: the class takes only messages
@Fqn('velo.reports.ReportSocket')
@WsController()
export class ReportSocket {
  @OnMessage('reports.build')
  @Input(BuildReport)
  @Output(Report)
  build(input: BuildReport): Promise<Report> { ... }
}

// reports.unit.ts: imported at start; it names the file without importing it
import { defineUnit } from '@leyyo/core';
import { wsServer } from '@leyyo/websocket';

export const reportsUnit = defineUnit('velo.reports.ReportsUnit', {
  entries: { 'velo.reports.ReportSocket': () => import('./report.socket.ts') },
});

wsServer.lazy('velo.reports.ReportSocket', { types: ['reports.build'] });
```

- **One source.** `wsServer.lazy` takes the `types` its `@OnMessage` methods take
  (`WsLazyOptions`); the class has `@Fqn(fqn)`, `@WsController()` and an `@OnMessage` method for
  each declared type, and no other. `entry` is the FQN or its `lazyEntry` handle.
- **Only messages.** `@OnConnect`, `@OnAuthenticate` and `@OnDisconnect` run for every connection
  and decide at start whether connections are secured, too early for a class loaded on a message:
  they stay on eager controllers, and a lazy class with one is refused
  (`leyyo.websocket.lazy-lifecycle-handler`).
- **Declaring.** `wsServer.lazy` is called where the units are defined, before the application
  starts. It refuses at once a malformed FQN (`leyyo.websocket.invalid-controller`), an empty
  `types` (`leyyo.websocket.no-types`), a type that is not dotted kebab-case or is one of the
  server's (`leyyo.websocket.invalid-type`), an FQN declared already
  (`leyyo.websocket.duplicate-controller`) and a call after the server was mounted
  (`leyyo.websocket.lazy-after-start`).
- **At mount** nothing is imported. An FQN that no unit lists stops the start
  (`leyyo.websocket.lazy-without-unit`). The declared types are routed like those of any
  controller: a type that another controller takes too stops the start
  (`leyyo.websocket.duplicate-message`), a plug of the same type is refused
  (`leyyo.websocket.plug-type-taken`), and the types are reported on the hub (see "Call
  endpoints") and listed in `wsServer.types`. The server listens for upgrades from the start as
  always.
- **The first message** of one of its types loads the unit through the catalog into the
  application's container and compiles the class, once: concurrent messages share the load, later
  ones find it loaded, and the load is logged at `info` (`lazy websocket controller loaded`, with
  `loadMs`). The message contract (`@WsApi`) and the security of the handlers (see "Handlers
  without security") are checked then, on the loaded class. With `isAuthRequired`, a connection
  that has not authenticated is refused before any handler (401), so it never loads the class (websocket-t185).
- **A failed load** fails that message like a failing handler, never the connection: the message
  is answered with the hidden `leyyo.core.InternalError` (an `error` frame for a message without
  `id`), logged (`a lazy websocket controller could not be loaded`) and counted `error` in
  `websocket_messages_total`; the connection stays open and the next message of its types loads
  again (websocket-t175). A module that does not load gives `leyyo.websocket.lazy-load-failed` (with its cause), a
  target that is no class of `@WsController` `leyyo.websocket.lazy-not-a-controller`, a class whose
  `@OnMessage` types differ from the declared ones `leyyo.websocket.lazy-types-mismatch` (with the
  `unhandled` and `undeclared` types), and a class with a connection handler
  `leyyo.websocket.lazy-lifecycle-handler`.
- **Imported early.** A class that other code imports before the start is still the lazy
  controller: it is compiled when its first message comes, never mounted as an eager one too; a
  connection handler on it then stops the start (`leyyo.websocket.lazy-lifecycle-handler`; websocket-t174, websocket-t176). A class
  of `@WsController` that `wsServer.lazy` does not name stays eager.
- **`@Lazy()` on the class** (common-1665) keeps the declaration on the class instead of
  `wsServer.lazy`: `@Lazy() @Fqn('velo.reports.ReportSocket') @WsController()`, and `leyyo extract`
  writes its record (kind `ws-controller`, the types of its `@OnMessage` methods) and its unit into
  `src/leyyo/gen/lazy.ts`. The mount routes the record's types without importing the class; the
  first message loads it and compares it with its record (`lazyRecords.verify`): a stale record
  (the class changed since `leyyo extract`) is a warning, `leyyo.core.lazy.stale.record`, and a type
  the class no longer handles fails its messages (websocket-t199). A class of `@Lazy()` that loaded
  at start is mounted as an eager one and compared with its record. A record without a type
  (`leyyo.websocket.no-types`) and a class with a record that `wsServer.lazy` names too
  (`leyyo.websocket.duplicate-controller`) stop the start (websocket-t200).
- **What stays eager.** The transport library (`ws`, Socket.IO) loads at start whatever the
  controllers are: `native` is used before any connection, the packages re-export values of the
  library, and the upgrade would turn async.
- **A unit loads as a whole.** The catalog imports every entry of the controller's unit; a
  controller that should load alone has a unit of its own. Loaded code stays until the process
  ends: JavaScript cannot unload a module.
- The declaration rests on `lazyHost` of `@leyyo/core`, as `listeners.lazy` of `@leyyo/broker` and
  `scheduler.lazy` of `@leyyo/scheduler` do: the same check at start, one shared load and a failed
  load tried again.

## A provider of your own

`WsLibProvider` and `SocketIoProvider` cover Node.js. A provider of your own extends `WsProvider`
and builds on two neutral shapes, so it is tied to neither `node:http` nor the `http-server`
provider:

- `start(upgrades, fullPath, sessions)` takes a `WsUpgradeSource`, anything with
  `addUpgrade(upgrade)` that hands the upgrades of `upgrade.path` to `upgrade.handle` (the
  `HttpUpgrade` of `@leyyo/server`, today the Node.js variant: `handle(request, socket, head)`).
  The server passes the `http-server` provider, which fits; a test or a host of its own passes
  any other source, a bare `node:http` server that hands its `upgrade` events on included.
  A source may also have `addRawPath({ path, handle })`, which hands on the plain requests of a
  path prefix (`handle(request, response)`, a `WsRawPath`; `HttpServerProvider.addRawPath` of
  `@leyyo/server`) for a transport without an upgrade (the long polling of
  `@leyyo/websocket-socketio`); a source without it still fits, and a provider that needs it
  refuses to start there. The server answers such a request 503 while it closes.
- `handshakeOf(request)` builds the `WsHandshake` of a connection from a `WsUpgradeRequest`:
  `url` (a path and query, `/orders-api/ws?room=a`, or a whole URL as a fetch `Request` gives it),
  `headers` (names in any case, read in lower case; a header given several times as a list,
  joined with `, `) and `remoteAddress`, the connection's address that becomes `ip` and `peer`
  (left out, the handshake has neither). It never reads an address from a header (websocket-t169).

```ts
handshakeOf({
  url: request.url ?? '/',
  headers: request.headers,
  remoteAddress: request.socket.remoteAddress,
});
```

`handshakeOf` no longer takes a Node.js `IncomingMessage`: a provider that passed one passes its
parts as above (both providers of this repository do).

Before it accepts an upgrade, a provider calls `sessions.authorize(handshake)`: a `WsRefusal`
(its status, headers and error body) refuses it, `undefined` lets it through. A provider on a
Node.js socket answers a refusal with `refuseUpgrade(socket, refusal)`, which writes it as an
HTTP/1.1 answer and closes the socket (websocket-167).

## Notifications of the records

`@leyyo/websocket/notification` sends the notifications of `@leyyo/entity` (an optional peer,
entity-23) to the recipient's open sockets: `WsNotificationChannel` is a `NotificationChannel`
that the application adds to `notifier`. A delivery goes to the room of its recipient through
`wsServer.toRoom`, so the relay carries it to every pod.

```ts
import { notifier } from '@leyyo/entity';
import { WsNotificationChannel } from '@leyyo/websocket/notification';

notifier.use(new WsNotificationChannel()); // `websocket`, to the room `users.<recipient id>`
// in a hook: ctx.notify({ id: customer.id }, new OrderShipped(order)), with 'websocket' in its channels
```

```jsonc
// server → every socket in the room users.<id>
{
  "type": "notification",
  "data": {
    "id": "…",
    "notification": "velo.shop.OrderShipped",
    "content": { "text": "Order o-7 shipped" },
    "entity": "velo.shop.Order",
    "createdAt": "…",
  },
}
```

| Option   | Default                 | What it does                                                        |
| -------- | ----------------------- | ------------------------------------------------------------------- |
| `name`   | `websocket`             | the channel's name, which notifications and recipients choose it by |
| `type`   | `notification`          | the message type the client gets                                    |
| `roomOf` | `users.${recipient.id}` | the room the recipient's connections join (`@OnAuthenticate` above) |

- `content` is what the notification renders for the channel (`render('websocket', recipient)`).
- The id is the delivery's: the outbox hands a delivery over at least once, so a client drops one
  it saw (websocket-t207).
- A recipient with no open socket gets nothing, and the send passes (websocket-t209): a socket
  keeps nothing; the inbox channel of `@leyyo/entity` keeps what must not be missed.

## Messages of the server

`error`, `ping`, `pong` and `auth` belong to the server; no `@OnMessage` takes them. Next to the
heartbeat of the protocol (ping frames every `pingIntervalMs`, which a browser answers without its
code seeing them; Socket.IO's own heartbeat), a client checks the connection itself with `ping`:
the server answers it with `pong` and the same data, or as the answer the client asked for, without
a handler or a metric. `error` carries the error of a message sent without asking for an answer;
`auth` is above.

## Error filters

`wsErrorFilters.add(filter)` (a `WsErrorFilterFunction`) changes the answer of an error class on this transport, as
`httpErrorFilters` of `@leyyo/server` does for HTTP. A filter gets the error as it is, the standard
body (`ErrorResponse`, already in the message's language, 5xx hidden) and the message type, and
gives a body or `undefined` for the next filter; the standard body is the last. A filter that
throws is logged and skipped.

```ts
wsErrorFilters.add(({ error, body }) =>
  error instanceof OrderLockedError
    ? { ...body, params: { ...body.params, retry: true } }
    : undefined,
);
```

`@WsErrorFilter(filter)` on a controller or an `@OnMessage` method adds filters of its own, asked
first: the handler's, then its controller's, then the application's. A message no handler takes,
and a lazy controller that cannot load, have only the application's.

## Metrics

`wsMetrics` measures the server through `metricFactory` of `@leyyo/core`. `@leyyo/app-infra` plugs
into this contract when the application imports it, so the metrics show on `/infra/metrics`; the
package never imports it (websocket-t186):

| Metric                     | Kind    | Labels           |
| -------------------------- | ------- | ---------------- |
| `websocket_connections`    | gauge   | `connection`     |
| `websocket_messages_total` | counter | `type`, `result` |

`connection` is the name of the `ws` provider (its technology by default: `ws-lib` for
`WsLibProvider`, `socket-io` for `SocketIoProvider`; the health check is then `websocket-ws-lib`
or `websocket-socket-io`), `default` before one is mounted. `type` is a message type of `@OnMessage`; a type no handler takes is
counted as `unknown`, so a client never makes a label of its own (websocket-t51). `result` is `ok` or `error`.
Without a metrics package plugged into the core (the application imports no `@leyyo/app-infra`)
nothing is measured.

## Call endpoints

When it mounts the handlers, the server reports them on the hub as call endpoints of
`@leyyo/core` (`websocket.endpoint-declared`, role `server`, tech the provider's `library`, `ws` or
`socket.io`): the path (context path included, `/orders-api/ws`) for the connection, and each
`@OnMessage` type (of a lazy controller too, before its class loads) as an endpoint of the same
path with the type in `method` (`{ target: '/orders-api/ws', method: 'orders.create' }`). The path
is observed with the first connection, a type with its first message. The types of the plugs are
reported the same way, and so are their topics (`isTopic` in their catalog), observed with the
first event delivered. A type no handler takes and the other types the server sends out (`send`,
`broadcast`, `toRoom`, a plug's notices) are not reported. Metadata only; counts are in the metrics.
Without a transport of the hub for the area `calls` (or the default) nothing is kept, sent or read
(2026-12-23). A hub attached after the mount still learns them: the server is the source of
`('websocket', 'server')` (`callEndpointTool.registerSource`, `@leyyo/core` 2.0.271), read once
when the transport comes, so no `leyyo.core.hub.endpoints.early` warning names the server.
The types of lazy controllers are among them, and reading them loads no class.
