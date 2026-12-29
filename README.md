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

░█████████████  ░███████ ░████████  ░███████
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██░██    ░██░██    ░██░██    ░██
░██   ░██   ░██ ░███████ ░██    ░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

_Providers for WebSocket servers and persistent bidirectional connections._

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/websocket-mono

The WebSocket server of the Leyyo platform for Node.js: the `ws` area and its providers. The
design is in `docs/design.md`.

Workspaces (each versions on its own):

| Workspace                                                                             | Package                                                                                | What it is                                                                                                                         |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| [base](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/base)         | [`@leyyo/websocket`](https://www.npmjs.com/package/@leyyo/websocket)                   | the area, the handlers and the server (`x-be-component`).                                                                          |
| [testing](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/testing)   | [`@leyyo/websocket-testing`](https://www.npmjs.com/package/@leyyo/websocket-testing)   | the shared provider tests on Vitest, a dev dependency of tests only (`x-be-component`).                                            |
| [ws](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/ws)             | [`@leyyo/websocket-ws`](https://www.npmjs.com/package/@leyyo/websocket-ws)             | the provider on the ws library (`x-be-component`).                                                                                 |
| [socketio](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/socketio) | [`@leyyo/websocket-socketio`](https://www.npmjs.com/package/@leyyo/websocket-socketio) | the provider on Socket.IO (`x-be-component`).                                                                                      |
| [pubsub](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/pubsub)     | [`@leyyo/websocket-pubsub`](https://www.npmjs.com/package/@leyyo/websocket-pubsub)     | the relay that carries broadcasts and room messages to every pod over `@leyyo/pubsub` (`x-be-component`).                          |
| [live](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/live)         | [`@leyyo/websocket-live`](https://www.npmjs.com/package/@leyyo/websocket-live)         | Live: calls of the HTTP routes up through the socket and record events down to the connections that subscribed (`x-be-component`). |
| [types](https://github.com/leyyo-dev/websocket-mono/tree/main/workspaces/types)       | [`@leyyo/websocket-types`](https://www.npmjs.com/package/@leyyo/websocket-types)       | the types of Live for front ends, without runtime code (`x-js-component`).                                                         |

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
