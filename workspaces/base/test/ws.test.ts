import { afterEach, describe, expect, it, vi } from 'vitest';
import { provider } from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnDisconnect,
  OnMessage,
  WsController,
  wsServer,
  type WsAnswer,
  type WsRelay,
} from '@leyyo/websocket';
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

describe('[2.2] answers that cannot be sent', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  it('[2.2.1] an answer the socket cannot send is answered with its error; the process goes on', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [OrderSocket] });
    const session = wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: {} },
    );
    const answers: WsAnswer[] = [];
    await new Promise<void>((resolve) => {
      session.receive({
        type: 'orders.create',
        data: undefined,
        answer: (answer) => {
          answers.push(answer);
          if ('data' in answer) {
            // As a library's send does with data it cannot write as JSON.
            throw new TypeError('Do not know how to serialize a BigInt');
          }
          resolve();
        },
      });
    });
    expect(answers).toHaveLength(2);
    expect(answers[0]).toEqual({ data: 'created' });
    expect(answers[1]).toMatchObject({ error: { name: 'InternalError' } });
  });

  it('[2.2.2] a socket that fails to send never ends the process; the next messages go on', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [OrderSocket] });
    const sent: string[] = [];
    const session = wsServer.open(
      {
        send: (type) => {
          sent.push(type);
          throw new TypeError('the socket is gone');
        },
        close: () => undefined,
      },
      { path: '/ws', query: {}, headers: {} },
    );
    // A ping without an id is answered with a pong the socket cannot send.
    session.receive({ type: 'ping', data: undefined });
    const answer = await new Promise<WsAnswer>((resolve) => {
      session.receive({ type: 'orders.create', data: undefined, answer: resolve });
    });
    expect(answer).toEqual({ data: 'created' });
    expect(sent).toEqual(['pong']);
    session.closed(1000, '');
  });
});

/** What the slow handlers of [2.3] did, in order. */
const steps: string[] = [];
/** Lets the running slow handler finish. */
let release: () => void = () => undefined;

@WsController()
class SlowSocket {
  @OnMessage('orders.slow')
  async slow(): Promise<string> {
    steps.push('message started');
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    steps.push('message done');
    return 'slow';
  }

  @OnDisconnect()
  async gone(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20));
    steps.push('disconnect done');
  }
}

describe('[2.3] close waits for the running handlers', () => {
  afterEach(async () => {
    release();
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    steps.length = 0;
  });

  /** Opens a connection whose socket reports its close at once, as a library does. */
  function connect(): { closes: number[] } {
    const socket = { closes: [] as number[] };
    const session = wsServer.open(
      {
        send: () => undefined,
        close: (code) => {
          socket.closes.push(code ?? 1000);
          session.closed(code ?? 1000, '');
        },
      },
      { path: '/ws', query: {}, headers: {} },
    );
    sessions.push(session);
    return socket;
  }
  const sessions: ReturnType<typeof wsServer.open>[] = [];

  it('[2.3.1] a message handler and the disconnect handlers finish before the provider closes', async () => {
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().attach();
    vi.spyOn(ws, 'close').mockImplementation(() => {
      steps.push('provider closed');
      return Promise.resolve();
    });
    wsServer.mount({ controllers: [SlowSocket] });
    const socket = connect();
    sessions[0]?.receive({ type: 'orders.slow', data: undefined, answer: () => undefined });
    await vi.waitFor(() => {
      expect(steps).toEqual(['message started']);
    });
    let isClosed = false;
    const closing = wsServer.close().then(() => {
      isClosed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(isClosed).toBe(false);
    release();
    await closing;
    expect(socket.closes).toEqual([1001]);
    expect(steps).toEqual([
      'message started',
      'message done',
      'disconnect done',
      'provider closed',
    ]);
  });

  it('[2.3.2] a handler that never ends holds the close only for drainTimeoutMs', async () => {
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ drainTimeoutMs: 50 }).attach();
    expect(ws.drainTimeoutMs).toBe(50);
    const closed = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [SlowSocket] });
    connect();
    sessions[0]?.receive({ type: 'orders.slow', data: undefined, answer: () => undefined });
    await vi.waitFor(() => {
      expect(steps).toEqual(['message started']);
    });
    const started = Date.now();
    await wsServer.close();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(closed).toHaveBeenCalledOnce();
    expect(steps).not.toContain('message done');
  });

  it('[2.3.3] a relay that fails to stop still lets the connections and the provider close', async () => {
    const relay: WsRelay = {
      start: () => Promise.resolve(),
      publish: () => Promise.resolve(),
      stop: () => Promise.reject(new TypeError('the channel is gone')),
    };
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ relay }).attach();
    const closed = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [SlowSocket] });
    await wsServer.connectRelay();
    const socket = connect();
    await wsServer.close();
    expect(socket.closes).toEqual([1001]);
    expect(closed).toHaveBeenCalledOnce();
    expect(steps).toEqual(['disconnect done']);
  });
});
