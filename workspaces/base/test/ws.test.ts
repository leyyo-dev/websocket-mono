import { afterEach, describe, expect, it } from 'vitest';
import { provider } from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import { OnMessage, WsController, wsServer } from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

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
    expect(() => FakeWsProvider.create(undefined, true).ws({ path: 'ws' }).attach()).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.invalid-path' }),
    );
    const ws = FakeWsProvider.create(undefined, true).ws({ path: '/live/orders' }).attach();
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
    FakeWsProvider.create(undefined, true).attach();
    expect(() => wsServer.mount({ controllers: [OrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.no-http-server' }),
    );
  });

  it('[2.1.4] a server that cannot upgrade is refused; one type has one handler', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    FakeWsProvider.create(undefined, true).attach();
    expect(() => wsServer.mount({ controllers: [OrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.http.upgrade-unsupported' }),
    );
    wsServer.$testReset();
    expect(() => wsServer.mount({ controllers: [OrderSocket, OtherOrderSocket] })).toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.duplicate-message' }),
    );
  });
});
