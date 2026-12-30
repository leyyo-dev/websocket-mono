import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { callEndpointTool, hub, provider } from '@leyyo/core';
import { type SentEvent, testMatch } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { NodeHttpProvider } from '@leyyo/server-node';
import { wsSuite } from '@leyyo/websocket-testing';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { connect } from './client.ts';

/** What the hub sends up. */
const central = MemoryHub.create();
const sent = central.sent as readonly SentEvent[];

// Before the suite mounts the server, so its path is reported at once.
beforeAll(() => {
  hub.use(central.transport());
});

afterAll(async () => {
  callEndpointTool.$testReset();
  await hub.stop();
  hub.$testReset();
});

wsSuite(
  1,
  (ws) => SocketIoProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);

describe('call endpoints', () => {
  test('[websocket-t87] the path is declared, and observed with the first connection', () => {
    const endpoint = { area: 'websocket', tech: 'socket.io', role: 'server', target: '/suite/ws' };
    testMatch.same(callEndpointTool.declared, testMatch.someOf([endpoint]));
    // The path alone; the message types are endpoints of their own (websocket-t88).
    const of = (channel: string) =>
      sent.filter((s) => s.channel === channel && !('method' in s.data)).map((s) => s.data);
    testMatch.like(of('websocket.endpoint-declared'), [{ ...endpoint, kind: 'declared' }]);
    testMatch.like(of('websocket.endpoint-observed'), [{ ...endpoint, kind: 'observed' }]);
  });

  test('[websocket-t88] a message type is declared with its type in method, and observed once', () => {
    const path = { area: 'websocket', tech: 'socket.io', role: 'server', target: '/suite/ws' };
    const endpoint = { ...path, method: 'orders.one' };
    testMatch.same(callEndpointTool.declared, testMatch.someOf([endpoint]));
    testMatch.same(
      callEndpointTool.declared,
      testMatch.someOf([{ ...path, method: 'trace.read' }]),
    );
    const of = (channel: string) =>
      sent
        .filter((s) => s.channel === channel)
        .map((s) => s.data)
        .filter((d) => 'method' in d && d.method === 'orders.one');
    testMatch.like(of('websocket.endpoint-declared'), [{ ...endpoint, kind: 'declared' }]);
    // The suite sent more than two messages of the type; only the first one is reported.
    testMatch.like(of('websocket.endpoint-observed'), [{ ...endpoint, kind: 'observed' }]);
  });

  test('[websocket-t89] a type no handler takes and the types sent out are not reported', () => {
    const methods = callEndpointTool.declared.map((e) => e.method);
    assert.ok(!methods.includes('orders.nothing'));
    assert.ok(!methods.includes('news'));
    assert.ok(
      !sent.some(
        (s) =>
          typeof s.data === 'object' &&
          (s.data as { method?: unknown }).method === 'orders.nothing',
      ),
    );
  });
});

describe('slow clients', () => {
  test('[websocket-t90] a connection with more than maxBufferedBytes waiting is disconnected, not sent to', () => {
    // The suite's provider is still in the area; this one is attached for the test alone.
    provider.$testClear('ws');
    const server = SocketIoProvider.create().ws({ maxBufferedBytes: 100 }).attach();
    provider.$testClear('ws');
    const emitted: string[] = [];
    let disconnects = 0;
    const raw = { writableLength: 0 };
    const socket = {
      request: { headers: {}, url: '/ws', socket: raw },
      conn: { transport: { name: 'websocket' }, on: () => undefined },
      handshake: { query: {} },
      emit: (type: string) => {
        emitted.push(type);
      },
      disconnect: () => {
        disconnects += 1;
      },
      onAny: () => undefined,
      on: () => undefined,
    };
    let transport: { send(type: string, data: unknown): void } | undefined;
    const sessions = {
      open: (given: { send(type: string, data: unknown): void }) => {
        transport = given;
        return { receive: () => undefined, closed: () => undefined };
      },
    };
    (server as unknown as { _accept(socket: unknown, sessions: unknown): void })._accept(
      socket,
      sessions,
    );
    transport?.send('first', 1);
    raw.writableLength = 101;
    transport?.send('second', 2);
    testMatch.same(emitted, ['first']);
    assert.equal(disconnects, 1);
  });
});

test('[websocket-t194] shutdown abort cuts the upgraded transport while native close is blocked', async () => {
  provider.$testClear('ws');
  const ws = SocketIoProvider.create('abort-close').ws({ closeTimeoutMs: 10_000 }).attach();
  provider.$testClear('ws');
  const http = createServer((_request, response) => {
    response.end('open');
  });
  ws.start(
    {
      addUpgrade: (upgrade) => {
        http.on('upgrade', (request, socket, head) => {
          if (new URL(request.url ?? '/', 'http://localhost').pathname === upgrade.path) {
            upgrade.handle(request, socket, head);
          }
        });
      },
    },
    '/shutdown',
    {
      authorize: () => Promise.resolve(undefined),
      open: () => ({ receive: () => undefined, closed: () => undefined }),
    },
  );
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  const client = await connect(`ws://127.0.0.1:${String(address.port)}/shutdown`, {});
  const release = Promise.withResolvers<undefined>();
  const blocked = vi.spyOn(ws.native.of('/').adapter, 'close').mockReturnValueOnce(release.promise);
  const abort = new AbortController();
  const closing = ws.close(abort.signal);
  try {
    abort.abort();
    await client.closed;
    const response = await fetch(`http://127.0.0.1:${String(address.port)}`);
    assert.equal(await response.text(), 'open');
  } finally {
    release.resolve(undefined);
    try {
      await closing;
    } finally {
      blocked.mockRestore();
      client.close();
      await new Promise<void>((resolve) => {
        http.close(() => {
          resolve();
        });
      });
    }
  }
});
