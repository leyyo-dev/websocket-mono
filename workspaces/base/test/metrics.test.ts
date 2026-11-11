import { afterEach, describe, expect, it } from 'vitest';
import { config, provider, type ProviderFactory } from '@leyyo/core';
import { MetricsService } from '@leyyo/app-infra';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnMessage,
  WsController,
  wsMetrics,
  WsProvider,
  wsServer,
  WsSetup,
  type WsInbound,
  type WsSetupOptions,
} from '@leyyo/websocket';

/** A provider that takes no upgrades; the test opens connections on the server itself. */
class FakeWsProvider extends WsProvider<undefined> {
  readonly native = undefined;
  readonly library = 'fake';

  static create(name?: string): WsSetup<FakeWsProvider> {
    const factory: ProviderFactory<FakeWsProvider, WsSetupOptions> = (o, n) =>
      new FakeWsProvider(n, o);
    return new WsSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<WsSetupOptions>) {
    super('fake', name, options.ws);
  }

  start(): void {
    // Connections come from wsServer.open in the test.
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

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
  it('[5.1.1] open connections are a gauge; messages are counted by type and result', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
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
    expect(text).toContain('websocket_connections{connection="live"} 1');
    expect(text).toContain('websocket_messages_total{type="stock.count",result="ok"} 2');
    expect(text).toContain('websocket_messages_total{type="stock.fail",result="error"} 1');
    expect(text).toContain('websocket_messages_total{type="unknown",result="error"} 1');
    expect(text).not.toContain('whatever');
  });
});
