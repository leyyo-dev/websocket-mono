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

🟩 leyyo
🟩 monorepo

🟦 typescript

🟥 x-monorepo

# @leyyo/websocket-mono

The WebSocket server of the Leyyo platform for Node.js: the `ws` area and its providers. The
design is in `docs/design.md`.

Workspaces (each versions on its own):

- `workspaces/base`: `@leyyo/websocket`, the area, the handlers and the server (`x-be-component`).
- `workspaces/ws`: `@leyyo/websocket-ws`, the provider on the ws library (`x-be-component`).
- `workspaces/socketio`: `@leyyo/websocket-socketio`, the provider on Socket.IO (`x-be-component`).
- `workspaces/pubsub`: `@leyyo/websocket-pubsub`, the relay that carries broadcasts and room
  messages to every pod over `@leyyo/pubsub` (`x-be-component`).

## Commands

- `npm run check`: types, lint, format, unused code (knip) and tests; it must pass before a commit.
- `npm run fix`: formats and fixes what lint can.
- `leyyo commit "<message>"`, `leyyo publish`: the global leyyo CLI (`npm i -g @leyyo/cli-runner`).
- `leyyo generate <kind> <Name>` (`leyyo g`): new files of the leyyo kinds; `leyyo generate help`.
