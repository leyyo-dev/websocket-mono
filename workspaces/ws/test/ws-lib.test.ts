import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { callEndpointTool, hub } from '@leyyo/core';
import { type SentEvent, testMatch, testTool } from '@leyyo/core/testing';
import { NodeHttpProvider } from '@leyyo/server-node';
import { wsSuite } from '@leyyo/websocket/testing/suite';
import { WsLibProvider } from '@leyyo/websocket-ws';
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
