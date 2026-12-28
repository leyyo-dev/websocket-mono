# Contributing

Leyyo monorepo of the WebSocket server (the leyyo `prv` and `mon` rules). The base package of the
`ws` area, `@leyyo/websocket` (the contract, the server, the handlers and the shared provider
tests), lives in `workspaces/base`; every provider lives in `workspaces/{role}` and is published
as `@leyyo/websocket-{role}`. The root `workspaces` field lists them in build order. The design
and its decisions are in `docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono. The developer tools
(bump, commit, publish, banner, generate) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

| Folder                | Package                     | Role                                  |
| --------------------- | --------------------------- | ------------------------------------- |
| `workspaces/base`     | `@leyyo/websocket`          | the `ws` area, handlers, server       |
| `workspaces/testing`  | `@leyyo/websocket-testing`  | `wsSuite`, `wsAuthSuite`, on Vitest   |
| `workspaces/ws`       | `@leyyo/websocket-ws`       | `WsLibProvider`, on the ws library    |
| `workspaces/socketio` | `@leyyo/websocket-socketio` | `SocketIoProvider`, on Socket.IO      |
| `workspaces/pubsub`   | `@leyyo/websocket-pubsub`   | `pubSubRelay`, broadcasts across pods |
| `workspaces/live`     | `@leyyo/websocket-live`     | `wsLive`, calls up and events down    |
| `workspaces/types`    | `@leyyo/websocket-types`    | contract and Live types, front ends   |

## Dependencies

- `@leyyo/core` and `@leyyo/server` come from the registry (leyyo/common-mono and
  leyyo/server-mono publish them). They are peer dependencies of every package, and dev
  dependencies for its own tests; `@leyyo/websocket` is linked from `workspaces/base` (`"*"`).
- Connections come in on the port of the `http-server` provider, through its upgrades
  (`HttpServerProvider.addUpgrade` of `@leyyo/server`); the `ws` area requires `http-server`. A
  provider sees only `WsUpgradeSource` (`addUpgrade`) and reads the handshake from a
  `WsUpgradeRequest` (`handshakeOf`), never from `HttpServerProvider` or an `IncomingMessage`.
- The library of a provider is installed by that provider only and re-exported from it.
- `@leyyo/websocket-pubsub` is a plug, not a provider: it builds on `@leyyo/pubsub` of
  leyyo/pubsub-mono (from the registry, a peer dependency), so the base package needs no pub/sub.
  `@leyyo/server-node` is a dev dependency of the providers, for their tests.
- `@leyyo/websocket-live` is a plug too (`plugs` of `.ws(...)`): it builds on `@leyyo/server`
  (`httpServer.dispatch`) and `@leyyo/common-http` (`virtualCallHeaders`), peer dependencies, and
  on `@leyyo/websocket-types`. `@leyyo/websocket` takes it too (a peer dependency), for the
  types of `@WsApi`. The types package has no runtime dependencies, no `packageGuard`
  and neither Node.js nor DOM types (`"types": []`), so front ends load it; its literals are
  registered by `@leyyo/websocket-live`.
- Inside this repository packages resolve to their source through the `@leyyo/websocket-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Every Leyyo monorepo has its own condition, so packages of another one resolve to their `dist/`.

- A lazy controller (`wsServer.lazy(entry, { types })`, broker-309) is declared through `lazyHost`
  of `@leyyo/core` (`handler/lazy-host.ts`), as `listeners.lazy` of leyyo/broker-mono is: its
  types are routed at mount, the class loads on the first message of one of them, and a failed
  load answers that message (a hidden 500) and loads again on the next. It takes only
  `@OnMessage` methods; a `@WsController` class stays eager. A `@Lazy() @WsController` class
  (common-1665) keeps its declaration on the class: `mount` routes it from its record
  (`lazyRecords.of('ws-controller')`, `{ options, methods: [{ member, args }] }`) through the same
  path, and compares the loaded class with it (`lazyRecords.verify` of `lazyRecords.hostDataOf`);
  one loaded at start is mounted eagerly and compared there.

- A server attached after the host's ready hook (record-39): `onAttach` of the area tells
  `wsAttachWatch` (`src/ws/attach-watch.ts`), and `WsServerHost._startLate` mounts it in the
  attach, registers its check and, after `serve`, starts its relay (`docs/design.md`,
  "Lifecycle", 2026-12-23). Providers need no code for it.

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs come from each
package's `src/leyyo/namespace.ts` (`FQN.of('X')`, prefix `leyyo.websocket`).

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[websocket-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Every provider runs the shared provider tests: `wsSuite` of `@leyyo/websocket-testing`, on a
  real port with the provider's own client.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).
- Shared helpers come from the registry: `testTool` of `@leyyo/core/testing` (config sources,
  `flush`, a recording hub transport) and `guardSuite` of `@leyyo/test/vitest` for every
  `guard.test.ts`.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each
package it changes and leaves the others as they are. Stage the files (`git add`), then
`leyyo commit "<message>"` raises the build number of the changed packages when needed
(`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook
(`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the
version of a package that did not change.
