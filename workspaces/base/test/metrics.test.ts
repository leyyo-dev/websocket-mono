import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { MemoryHttpProvider } from '@leyyo/server';
import { OnMessage, WsController, wsMetrics, wsServer, type WsInbound } from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

@WsController()
class StockSocket {
  @OnMessage('stock.count')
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

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  wsMetrics.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  config.$testReset();
});

describe('[5.1] metrics', () => {
  test('[5.1.1] open connections are a gauge; messages are counted by type and result', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new MetricsService();
    wsMetrics.attach(service);
    wsMetrics.attach(service);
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
    const text = await service.render();
    assert.ok(text.includes('websocket_connections{connection="live"} 1'));
    assert.ok(text.includes('websocket_messages_total{type="stock.count",result="ok"} 2'));
    assert.ok(text.includes('websocket_messages_total{type="stock.fail",result="error"} 1'));
    assert.ok(text.includes('websocket_messages_total{type="unknown",result="error"} 1'));
    assert.ok(!text.includes('whatever'));
  });
});
