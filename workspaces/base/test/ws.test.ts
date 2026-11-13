import { afterEach, describe, expect, it } from 'vitest';
import { provider, type ProviderFactory } from '@leyyo/core';
import { MemoryHttpProvider, type HttpServerProvider } from '@leyyo/server';
import {
  OnMessage,
  WsController,
  WsProvider,
  wsServer,
  WsSetup,
  type WsSetupOptions,
} from '@leyyo/websocket';

/** A provider that only records where it was started. */
class FakeWsProvider extends WsProvider<undefined> {
  readonly native = undefined;
  readonly library = 'fake';
  started: string | undefined;

  static create(): WsSetup<FakeWsProvider> {
    const factory: ProviderFactory<FakeWsProvider, WsSetupOptions> = (o, n) =>
      new FakeWsProvider(n, o);
    return new WsSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<WsSetupOptions>) {
    super('fake', name, options.ws);
  }

  start(http: HttpServerProvider, fullPath: string): void {
    http.addUpgrade({ path: fullPath, handle: () => undefined });
    this.started = fullPath;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

@WsController()
class OrderSocket {
  @OnMessage('orders.create')
  create(): string {
    return 'created';
  }
}

@WsController()
class OtherOrderSocket {
  @OnMessage('orders.create')
  create(): string {
    return 'again';
  }
}

describe('[2.1] setup', () => {
  afterEach(() => {
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  it('[2.1.1] the path is kebab-case segments; the defaults are set', () => {
    expect(() => FakeWsProvider.create().ws({ path: 'ws' }).attach()).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.invalid-path' }),
    );
    const ws = FakeWsProvider.create().ws({ path: '/live/orders' }).attach();
    expect(ws).toMatchObject({
      area: 'ws',
      path: '/live/orders',
      maxPayloadBytes: 1_048_576,
      pingIntervalMs: 30_000,
    });
  });

  it('[2.1.2] a message type is dotted kebab-case and never error, ping, pong or auth', () => {
    for (const type of [
      'Orders.create',
      'orders_create',
      'error',
      'ping',
      'pong',
      'auth',
      'orders.',
    ]) {
      expect(() => {
        class BadSocket {
          @OnMessage(type)
          take(): string {
            return type;
          }
        }
        return BadSocket;
      }).toThrow(expect.objectContaining({ code: 'leyyo.websocket.invalid-type' }));
    }
  });

  it('[2.1.3] without controllers and a provider nothing mounts; controllers need both servers', () => {
    expect(wsServer.mount({ controllers: [] })).toBeUndefined();
    expect(() => wsServer.mount({ controllers: [OrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.no-server' }),
    );
    FakeWsProvider.create().attach();
    expect(() => wsServer.mount({ controllers: [OrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.no-http-server' }),
    );
  });

  it('[2.1.4] a server that cannot upgrade is refused; one type has one handler', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    FakeWsProvider.create().attach();
    expect(() => wsServer.mount({ controllers: [OrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.http.upgrade-unsupported' }),
    );
    wsServer.$testReset();
    expect(() => wsServer.mount({ controllers: [OrderSocket, OtherOrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.duplicate-message' }),
    );
  });
});
