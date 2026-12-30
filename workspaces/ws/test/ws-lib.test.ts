import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { callEndpointTool, hub, provider } from '@leyyo/core';
import { type SentEvent, testMatch } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { NodeHttpProvider } from '@leyyo/server-node';
import { wsSuite } from '@leyyo/websocket-testing';
import { WsLibProvider } from '@leyyo/websocket-ws';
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
  (ws) => WsLibProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);

describe('call endpoints', () => {
  test('[websocket-t103] the path is declared, and observed with the first connection', () => {
    const endpoint = { area: 'websocket', tech: 'ws', role: 'server', target: '/suite/ws' };
    testMatch.same(callEndpointTool.declared, testMatch.someOf([endpoint]));
    // The path alone; the message types are endpoints of their own (websocket-t104).
    const of = (channel: string) =>
      sent.filter((s) => s.channel === channel && !('method' in s.data)).map((s) => s.data);
    testMatch.like(of('websocket.endpoint-declared'), [{ ...endpoint, kind: 'declared' }]);
    testMatch.like(of('websocket.endpoint-observed'), [{ ...endpoint, kind: 'observed' }]);
  });

  test('[websocket-t104] a message type is declared with its type in method, and observed once', () => {
    const path = { area: 'websocket', tech: 'ws', role: 'server', target: '/suite/ws' };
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

  test('[websocket-t105] a type no handler takes and the types sent out are not reported', () => {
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

test('[websocket-t195] shutdown abort cuts the upgraded transport while native close is blocked', async () => {
  provider.$testClear('ws');
  const ws = WsLibProvider.create('abort-close').ws({ closeTimeoutMs: 10_000 }).attach();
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
  const nativeClose = ws.native.close.bind(ws.native);
  const blocked = vi.spyOn(ws.native, 'close').mockImplementationOnce((callback) => {
    void release.promise.then(() => {
      nativeClose(callback);
    });
  });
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
