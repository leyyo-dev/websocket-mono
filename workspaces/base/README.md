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
