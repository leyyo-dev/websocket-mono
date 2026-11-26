import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { callEndpointTool, hub, provider } from '@leyyo/core';
import { type SentEvent, testMatch, testTool } from '@leyyo/core/testing';
import { NodeHttpProvider } from '@leyyo/server-node';
import { wsSuite } from '@leyyo/websocket/testing/suite';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { connect } from './client.ts';

/** What the hub sends up, captured. */
const sent: SentEvent[] = [];

// Before the suite mounts the server, so its path is reported at once.
beforeAll(() => {
  hub.use(testTool.transport(sent));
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
