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
when it drains. Providers run the shared tests of `@leyyo/websocket/testing` (`wsSuite`).

## Authentication

Every call of a connection carries the upgrade request it came in with as `CALL_REQUEST` of
`@leyyo/core`, so `@Authenticate` of `@leyyo/security` and the caller middleware of
`@leyyo/caller` work as they do on HTTP. A credential is verified for each message: a token that
expired or was revoked while the connection is open is refused (401) from that message on. Before
it expires the client sends the new one in an `auth` message, `{ type: 'auth', data: {
authorization: 'Bearer ...' } }`: it replaces that header for the next messages of the connection
(only the headers of `credentialHeaders` of `.ws(...)`, `['authorization']` by default; anything
else is `InvalidCredentialsMessageError`, and the old credentials stay). It is verified with the
next message that needs it. On `@OnConnect` `@Authenticate` refuses the connection (1008); until
the `@OnConnect` handlers passed, no send, broadcast or room message reaches the connection.

Browsers connect only from the same origin (the upgrade's `Host`) unless `allowedOrigins` of
`.ws(...)` lists theirs; the upgrade's W3C `baggage` header is read only with
`isBaggageTrusted: true`; a connection with more than `maxMessagesInFlight` (32) messages running
at once is closed (1008), and one with more than `maxBufferedBytes` (4 MB) waiting to go out
(a client that reads slower than it is sent to) is closed (1013) instead of being buffered
without end. A shutdown stops taking messages, waits for the handlers still running (messages,
then the `@OnDisconnect` handlers of the closed connections) at most `drainTimeoutMs` (10 seconds)
in all, closes every connection with 1001 and waits at most `closeTimeoutMs` (5 seconds) for the
close handshakes; the connections still open after it are cut. A relay that fails to stop is
logged, and the rest still closes.

```ts
@WsController()
export class OrderSocket {
  @OnConnect()
  @Authenticate()
  joined(_input: undefined, ctx: HandlerContext): void { ... }

  @OnMessage('orders.create')
  @Authenticate()
  @HasPermission('orders:create')
  create(input: CreateOrder): Promise<Order> { ... }
}
```

A browser cannot set headers on a WebSocket: it sends the token in the query
(`/ws?--authorization=Bearer%20...`), which the JWT scheme reads only with `SECURITY_JWT_QUERY=true`
(tokens in URLs end up in access logs). The caller middleware run for each message too:
`@CallerLanguage` of `@leyyo/caller-language` sets the language from the `Accept-Language` of the
upgrade request, so the errors of a handler come in it: the tag the language policy of leyyo/core
accepted (`pt` by default, `pt-BR` with texts of their own once `@leyyo/i18n-locale` is attached;
an error message carries no locale field). A type no handler takes runs the
application's `ws` enrichers (`pipeline.use(...)`, or the `pipeline` of `wsServer.mount`) before
its `MessageNotFoundError`, which then comes in the same language. Leave `@Authenticate` off `@OnDisconnect`: it runs after
the client left, when its token may have expired.

## Messages of the server

`error`, `ping`, `pong` and `auth` belong to the server; no `@OnMessage` takes them. Next to the
heartbeat of the protocol (ping frames every `pingIntervalMs`, which a browser answers without its
code seeing them; Socket.IO's own heartbeat), a client checks the connection itself with `ping`:
the server answers it with `pong` and the same data, or as the answer the client asked for, without
a handler or a metric. `error` carries the error of a message sent without asking for an answer;
`auth` is above.

## Metrics

When the application has imported `@leyyo/app-infra`, `WsServerHost` attaches `wsMetrics` before
it mounts the handlers, and the server is measured on the metrics endpoint:

| Metric                     | Kind    | Labels           |
| -------------------------- | ------- | ---------------- |
| `websocket_connections`    | gauge   | `connection`     |
| `websocket_messages_total` | counter | `type`, `result` |

`connection` is the name of the `ws` provider (its technology by default, e.g. `ws`), `default`
before one is mounted. `type` is a message type of `@OnMessage`; a type no handler takes is
counted as `unknown`, so a client never makes a label of its own. `result` is `ok` or `error`.
Without `@leyyo/app-infra` nothing is measured.

## Call endpoints

When it mounts the handlers, the server reports them on the hub as call endpoints of
`@leyyo/core` (`websocket.endpoint-declared`, role `server`, tech the provider's `library`, `ws` or
`socket.io`): the path (context path included, `/orders-api/ws`) for the connection, and each
`@OnMessage` type as an endpoint of the same path with the type in `method`
(`{ target: '/orders-api/ws', method: 'orders.create' }`). The path is observed with the first
connection, a type with its first message. A type no handler takes and the types the server sends
out are not reported. Metadata only; counts are in the metrics.
