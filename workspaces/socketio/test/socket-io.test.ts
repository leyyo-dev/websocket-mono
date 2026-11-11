import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callEndpointTool, hub } from '@leyyo/core';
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
const sent: { channel: string; data: object }[] = [];

// Before the suite mounts the server, so its path is reported at once.
beforeAll(() => {
  hub.use({
    send: (channel, data) => {
      sent.push({ channel, data });
      return Promise.resolve();
    },
    request: () => Promise.reject(new Error('no requests in this test')),
    consume: () => Promise.resolve(() => Promise.resolve()),
  });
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
  it('[1.2.1] the path is declared, and observed with the first connection', () => {
    const endpoint = { area: 'websocket', tech: 'socket.io', role: 'server', target: '/suite/ws' };
    expect(callEndpointTool.declared).toContainEqual(endpoint);
    // The path alone; the message types are endpoints of their own ([1.2.2]).
    const of = (channel: string) =>
      sent.filter((s) => s.channel === channel && !('method' in s.data)).map((s) => s.data);
    expect(of('websocket.endpoint-declared')).toEqual([
      expect.objectContaining({ ...endpoint, kind: 'declared' }),
    ]);
    expect(of('websocket.endpoint-observed')).toEqual([
      expect.objectContaining({ ...endpoint, kind: 'observed' }),
    ]);
  });

  it('[1.2.2] a message type is declared with its type in method, and observed once', () => {
    const path = { area: 'websocket', tech: 'socket.io', role: 'server', target: '/suite/ws' };
    const endpoint = { ...path, method: 'orders.one' };
    expect(callEndpointTool.declared).toContainEqual(endpoint);
    expect(callEndpointTool.declared).toContainEqual({ ...path, method: 'trace.read' });
    const of = (channel: string) =>
      sent
        .filter((s) => s.channel === channel)
        .map((s) => s.data)
        .filter((d) => 'method' in d && d.method === 'orders.one');
    expect(of('websocket.endpoint-declared')).toEqual([
      expect.objectContaining({ ...endpoint, kind: 'declared' }),
    ]);
    // The suite sent more than two messages of the type; only the first one is reported.
    expect(of('websocket.endpoint-observed')).toEqual([
      expect.objectContaining({ ...endpoint, kind: 'observed' }),
    ]);
  });

  it('[1.2.3] a type no handler takes and the types sent out are not reported', () => {
    const methods = callEndpointTool.declared.map((e) => e.method);
    expect(methods).not.toContain('orders.nothing');
    expect(methods).not.toContain('news');
    expect(sent.map((s) => s.data)).not.toContainEqual(
      expect.objectContaining({ method: 'orders.nothing' }),
    );
  });
});
