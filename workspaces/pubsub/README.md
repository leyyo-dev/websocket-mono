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

                    ░██                           ░██
                    ░██                           ░██
░████████ ░██    ░██░████████  ░███████ ░██    ░██░████████
░██    ░██░██    ░██░██    ░██░██       ░██    ░██░██    ░██
░██    ░██░██    ░██░██    ░██ ░███████ ░██    ░██░██    ░██
░███   ░██░██   ░███░███   ░██       ░██░██   ░███░███   ░██
░██░█████  ░█████░██░██░█████  ░███████  ░█████░██░██░█████
░██
░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/websocket-pubsub

Carries the broadcasts and room messages of the Leyyo WebSocket server to every pod of the
service, over a pub/sub connection of `@leyyo/pubsub`.

```bash
npm install @leyyo/core @leyyo/server @leyyo/websocket @leyyo/pubsub @leyyo/pubsub-redis @leyyo/websocket-pubsub
```

```ts
PubsubRedis.create().configure(PUBSUB_REDIS_CONFIG).attach();
WsLibProvider.create().ws({ path: '/ws', relay: pubsubRelay() }).attach();

await wsServer.toRoom('users.42', 'orders.order-shipped', { orderId }); // on whichever pod
```

- Every pod publishes `wsServer.broadcast` and `toRoom` to one channel of the service,
  `<service>.ws-message-sent`, and sends what arrives there to its own connections.
- `pubsubRelay({ pubsub: 'events', channel: 'orders.ws-message-sent' })` picks another connection (by its name, a DI token or itself)
  or channel; the `main` connection and the service's channel otherwise.
- Delivery is at most once, like the sockets; `wsServer.send(connectionId, ...)` stays on the pod
  of the connection, so reach a user through a room their connections join.
