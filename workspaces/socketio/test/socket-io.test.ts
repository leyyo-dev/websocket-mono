import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { callEndpointTool, hub, provider } from '@leyyo/core';
import { type SentEvent, testMatch, testTool } from '@leyyo/core/testing';
import { NodeHttpProvider } from '@leyyo/server-node';
import type { WsAnswer } from '@leyyo/websocket';
import { wsSuite, type SuiteClient } from '@leyyo/websocket/testing';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { io } from 'socket.io-client';

/** A Socket.IO client: events are messages, acknowledgements their answers. */
function connect(url: string, headers: Readonly<Record<string, string>>): Promise<SuiteClient> {
  const parsed = new URL(url);
  const socket = io(`http://${parsed.host}`, {
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    transports: ['websocket'],
    extraHeaders: { ...headers },
    reconnection: false,
    forceNew: true,
  });
  const closed = new Promise<undefined>((resolve) => {
    socket.on('disconnect', () => {
      resolve(undefined);
    });
  });
  const client: SuiteClient = {
    request: (type, data) => socket.emitWithAck(type, data) as Promise<WsAnswer>,
    emit: (type, data) => {
      socket.emit(type, data);
    },
    next: (type) =>
      new Promise((resolve) => {
        socket.once(type, resolve);
      }),
    closed,
    hasCloseCodes: false,
    close: () => {
      socket.disconnect();
    },
  };
  return new Promise((resolve, reject) => {
    socket.once('connect', () => {
      resolve(client);
    });
    socket.once('connect_error', reject);
  });
}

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

describe('[1.2] call endpoints', () => {
  test('[1.2.1] the path is declared, and observed with the first connection', () => {
    const endpoint = { area: 'websocket', tech: 'socket.io', role: 'server', target: '/suite/ws' };
    testMatch.same(callEndpointTool.declared, testMatch.someOf([endpoint]));
    // The path alone; the message types are endpoints of their own ([1.2.2]).
    const of = (channel: string) =>
      sent.filter((s) => s.channel === channel && !('method' in s.data)).map((s) => s.data);
    testMatch.like(of('websocket.endpoint-declared'), [{ ...endpoint, kind: 'declared' }]);
    testMatch.like(of('websocket.endpoint-observed'), [{ ...endpoint, kind: 'observed' }]);
  });

  test('[1.2.2] a message type is declared with its type in method, and observed once', () => {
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

  test('[1.2.3] a type no handler takes and the types sent out are not reported', () => {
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

describe('[1.3] slow clients', () => {
  test('[1.3.1] a connection with more than maxBufferedBytes waiting is disconnected, not sent to', () => {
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
