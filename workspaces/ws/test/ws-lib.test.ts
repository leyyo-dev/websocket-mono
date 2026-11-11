import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callEndpointTool, hub } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import type { WsAnswer } from '@leyyo/websocket';
import { wsSuite, type SuiteClient } from '@leyyo/websocket/testing';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

/** A client of the JSON frames of the ws provider. */
function connect(url: string, headers: Readonly<Record<string, string>>): Promise<SuiteClient> {
  const socket = new WebSocket(url, { headers });
  const waiting = new Map<string, (answer: WsAnswer) => void>();
  const listeners: { type: string; take: (data: unknown) => void }[] = [];
  let next = 0;
  const closed = new Promise<number>((resolve) => {
    socket.on('close', (code) => {
      resolve(code);
    });
  });
  socket.on('message', (raw) => {
    const frame = JSON.parse((raw as Buffer).toString('utf8')) as {
      type: string;
      replyTo?: string;
      data: unknown;
    };
    if (frame.replyTo !== undefined) {
      waiting.get(frame.replyTo)?.(
        frame.type === 'error' ? ({ error: frame.data } as WsAnswer) : { data: frame.data },
      );
      waiting.delete(frame.replyTo);
      return;
    }
    const index = listeners.findIndex((l) => l.type === frame.type);
    if (index >= 0) {
      listeners.splice(index, 1)[0]?.take(frame.data);
    }
  });
  const client: SuiteClient = {
    request: (type, data) => {
      next += 1;
      const id = String(next);
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ type, id, data }));
      });
    },
    emit: (type, data) => {
      socket.send(JSON.stringify({ type, data }));
    },
    next: (type) =>
      new Promise((resolve) => {
        listeners.push({ type, take: resolve });
      }),
    closed,
    hasCloseCodes: true,
    close: () => {
      socket.close();
    },
  };
  return new Promise((resolve, reject) => {
    socket.once('open', () => {
      resolve(client);
    });
    socket.once('error', reject);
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
  (ws) => WsLibProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);

describe('[1.2] call endpoints', () => {
  it('[1.2.1] the path is declared, and observed with the first connection', () => {
    const endpoint = { area: 'websocket', tech: 'ws', role: 'server', target: '/suite/ws' };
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
    const path = { area: 'websocket', tech: 'ws', role: 'server', target: '/suite/ws' };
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
