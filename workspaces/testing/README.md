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

   ░██                        ░██   ░██
   ░██                        ░██
░████████░███████  ░███████░████████░██░████████  ░████████
   ░██  ░██    ░██░██         ░██   ░██░██    ░██░██    ░██
   ░██  ░█████████ ░███████   ░██   ░██░██    ░██░██    ░██
   ░██  ░██              ░██  ░██   ░██░██    ░██░██   ░███
    ░████░███████  ░███████    ░████░██░██    ░██ ░█████░██
                                                        ░██
                                                  ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 websocket
🟩 testing
🟩 stable
🟩 node-only

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

Runtime: Node.js only (test tooling).

# @leyyo/websocket-testing

The shared tests of the WebSocket server providers, on Vitest: every provider runs them from its
own test file against a real port with its own client, so all of them keep the same behaviour.

```bash
npm install --save-dev vitest @leyyo/websocket-testing
```

```ts
import { wsSuite, wsAuthSuite } from '@leyyo/websocket-testing';

wsSuite(1, (ws) => SocketIoProvider.create().ws(ws).attach(), attachHttp, connect);
```

It is a test package: a dev dependency of tests only, never a dependency of production code, so
an application installed with `npm ci --omit=dev` carries neither it nor Vitest.

## Exports

- `wsSuite`: the shared tests of a WebSocket server provider.
- `wsAuthSuite`: the authentication by the first message, with the required mode on and a deadline (`isAuthRequired`, `authTimeoutMs`); a test file of its own, since one process holds one server.

Types:

- `SuiteConnect`: opens a client of the provider's protocol on a URL, with the given upgrade headers.
- `SuiteClient`: a client of the provider's protocol, as the suite drives it.
