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
- A pod sends on only messages of the server's shape (`type` in dotted kebab-case and not
  reserved, plain JSON `data`, a text `room`, within `maxPayloadBytes`); anything else on the
  channel is dropped and logged.
- With `WS_RELAY_KEY` (32 bytes or more; `WS_RELAY_PREVIOUS_KEY` while a rotation runs) every
  message is signed and one without a valid signature is dropped, at most one warning a minute:
  whoever may publish on the channel but has no key cannot reach the browsers. Every pod of the
  service needs the same key. A signature is taken once per process, so one relay per channel and
  process. Without the key messages are not signed and the relay starts with a developer warning
  (`leyyo.websocket.pubsub.unsigned-relay`): set the key outside local development, and keep the
  channel's credentials to the service.
- When the pub/sub connection is down as the server starts (an optional one), the relay cannot
  start: the start goes on, the server tries the relay again with a growing wait (1 s doubled up
  to 30 s, spread by ±20 %) until it starts, and meanwhile broadcasts and room messages reach only this pod, with a
  warning at most once a minute.
- Delivery is at most once, like the sockets; `wsServer.send(connectionId, ...)` stays on the pod
  of the connection, so reach a user through a room their connections join.
