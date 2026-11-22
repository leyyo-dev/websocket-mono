import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, Output, provider, testResets, type MetricLabels } from '@leyyo/core';
import { testTool, type RecordingInfra } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';
import { OnMessage, WsController, wsMetrics, wsServer, type WsInbound } from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

@WsController()
class StockSocket {
  @OnMessage('stock.count')
  @Output('number')
  count(): number {
    return 3;
  }

  @OnMessage('stock.fail')
  fail(): Promise<number> {
    return Promise.reject(new Error('down'));
  }
}

/** Sends a message and waits for its answer. */
function ask(receive: (message: WsInbound) => void, type: string): Promise<void> {
  return new Promise((resolve) => {
    receive({
      type,
      data: undefined,
      answer: () => {
        resolve();
      },
    });
  });
}

/** The value `name` reached under exactly `labels`: what its `inc` added and its `dec` took away. */
function valueOf(infra: RecordingInfra, name: string, labels: MetricLabels): number {
  return (infra.metrics.get(name)?.calls ?? [])
    .filter(
      (c) =>
        Object.keys(c.labels).length === Object.keys(labels).length &&
        Object.entries(labels).every(([k, v]) => c.labels[k] === v),
    )
    .reduce((total, c) => total + (c.op === 'dec' ? -c.value : c.value), 0);
}

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  wsMetrics.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  config.$testReset();
  await testResets.$testRun();
});

describe('metrics', () => {
  test('[websocket-t51] open connections are a gauge; messages are counted by type and result', async () => {
    config.load({ sources: [testTool.source()] });
    const infra = testTool.infra();
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create('live').attach();
    wsServer.mount({ controllers: [StockSocket] });
    const socket = { send: () => undefined, close: () => undefined };
    const first = wsServer.open(socket, { path: '/ws', query: {}, headers: {} });
    const second = wsServer.open(socket, { path: '/ws', query: {}, headers: {} });
    await ask((m) => {
      first.receive(m);
    }, 'stock.count');
    await ask((m) => {
      first.receive(m);
    }, 'stock.count');
    await ask((m) => {
      first.receive(m);
    }, 'stock.fail');
    await ask((m) => {
      first.receive(m);
    }, 'stock.whatever-the-client-sends');
    second.closed(1000, '');
    second.closed(1000, '');
    assert.equal(infra.metrics.get('websocket_connections')?.kind, 'gauge');
    assert.equal(valueOf(infra, 'websocket_connections', { connection: 'live' }), 1);
    const messages = 'websocket_messages_total';
    assert.equal(valueOf(infra, messages, { type: 'stock.count', result: 'ok' }), 2);
    assert.equal(valueOf(infra, messages, { type: 'stock.fail', result: 'error' }), 1);
    assert.equal(valueOf(infra, messages, { type: 'unknown', result: 'error' }), 1);
    const types = (infra.metrics.get(messages)?.calls ?? []).map((c) => c.labels['type'] ?? '');
    assert.ok(types.every((t) => !t.includes('whatever')));
  });
});
