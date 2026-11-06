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
