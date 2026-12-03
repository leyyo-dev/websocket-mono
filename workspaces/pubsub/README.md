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

🟩 leyyo
🟩 websocket
🟩 pubsub
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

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
  process (websocket-t188). Without the key the relay does not start: its start fails with the `DeveloperError`
  `leyyo.websocket.pubsub.missing-relay-key`, and so does the start of the server. Only on a
  single-tenant private network, where nothing but the pods of the service can publish on the
  channel, opt in to an unsigned relay with `WS_RELAY_IS_UNSIGNED_ALLOWED=true` or
  `pubsubRelay({ isUnsignedAllowed: true })` (the option wins over the setting); it then takes
  unsigned messages and starts with a developer warning (`leyyo.websocket.pubsub.relay.unsigned`).
- When the pub/sub connection is down as the server starts (an optional one), the relay cannot
  start: the start goes on, the server tries the relay again with a growing wait (1 s doubled up
  to 30 s, spread by ±20 %) until it starts, and meanwhile broadcasts and room messages reach only this pod, with a
  warning at most once a minute (websocket-t58).
- Delivery is at most once, like the sockets (websocket-t188); `wsServer.send(connectionId, ...)` stays on the pod
  of the connection, so reach a user through a room their connections join.

**Breaking (2026-11-16):** a relay without `WS_RELAY_KEY` no longer starts with a warning; it is
refused (`leyyo.websocket.pubsub.missing-relay-key`), which stops the start of the WebSocket
server. Set `WS_RELAY_KEY` (the same key on every pod), or, only on a single-tenant private
network, opt in to today's unsigned relay with `WS_RELAY_IS_UNSIGNED_ALLOWED=true` or
`pubsubRelay({ isUnsignedAllowed: true })`. The check runs also before the config is loaded, so
code that starts a relay itself without a loaded config needs the key's config or the option.

## Settings

Read from `WsRelayConfig` (`WS_RELAY_*`) once the config is loaded:

| Key                            | Default | What                                                                                 |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `WS_RELAY_KEY`                 | none    | the signing key of the pods of the service, at least 32 bytes; secret                |
| `WS_RELAY_PREVIOUS_KEY`        | none    | the key before it, still accepted while a rotation runs; secret                      |
| `WS_RELAY_IS_UNSIGNED_ALLOWED` | `false` | `true` lets a relay without `WS_RELAY_KEY` start, unsigned, with a developer warning |

Options of `pubsubRelay(...)`: `pubsub` (the connection), `channel` and `isUnsignedAllowed`
(over `WS_RELAY_IS_UNSIGNED_ALLOWED`).
