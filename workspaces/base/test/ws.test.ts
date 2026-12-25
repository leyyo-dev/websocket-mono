import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  CALL_REQUEST,
  config,
  HIDDEN_ERROR_NAME,
  Injectable,
  logger,
  OnServe,
  OnVerify,
  NoInput,
  Output,
  provider,
  type HandlerContext,
} from '@leyyo/core';
import { MemoryHttpProvider, type HttpUpgrade } from '@leyyo/server';
import {
  OnAuthenticate,
  OnDisconnect,
  OnMessage,
  WsController,
  wsServer,
  WsServerHost,
  WS_CONNECTION,
  handshakeOf,
  type WsAnswer,
  type WsRelay,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

@WsController()
class OrderSocket {
  @OnMessage('orders.create')
  @Output('string')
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

describe('setup', () => {
  afterEach(() => {
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t64] the path is kebab-case segments; the defaults are set', () => {
    assert.throws(
      () => FakeWsProvider.create(undefined, true).ws({ path: 'ws' }).attach(),
      testMatch.error({ code: 'leyyo.websocket.invalid-path' }),
    );
    const ws = FakeWsProvider.create(undefined, true).ws({ path: '/live/orders' }).attach();
    testMatch.like(ws, {
      area: 'ws',
      path: '/live/orders',
      maxPayloadBytes: 1_048_576,
      pingIntervalMs: 30_000,
    });
  });

  test('[websocket-t65] a message type is dotted kebab-case and never error, ping, pong or auth', () => {
    for (const type of [
      'Orders.create',
      'orders_create',
      'error',
      'ping',
      'pong',
      'auth',
      'orders.',
    ]) {
      assert.throws(
        () => {
          class BadSocket {
            @OnMessage(type)
            take(): string {
              return type;
            }
          }
          return BadSocket;
        },
        testMatch.error({ code: 'leyyo.websocket.invalid-type' }),
      );
    }
  });

  test('[websocket-t66] without controllers and a provider nothing mounts; controllers need both servers', () => {
    assert.equal(wsServer.mount({ controllers: [] }), undefined);
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.no-server' }),
    );
    FakeWsProvider.create(undefined, true).attach();
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.no-http-server' }),
    );
  });

  test('[websocket-t67] a server that cannot upgrade is refused; one type has one handler', () => {
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    FakeWsProvider.create(undefined, true).attach();
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.http.upgrade-unsupported' }),
    );
    wsServer.$testReset();
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket, OtherOrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.duplicate-message' }),
    );
  });
});

describe('controllers of the application', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t196] partial upgrade registration closes its provider and keeps the competing route', async () => {
    const http = MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().attach();
    const competing = { path: ws.path + '/', handle: vi.fn() };
    const registered = new Map<string, HttpUpgrade>([[competing.path, competing]]);
    vi.spyOn(http, 'addUpgrade').mockImplementation((upgrade) => {
      if (registered.has(upgrade.path)) {
        throw new Error('injected duplicate upgrade');
      }
      registered.set(upgrade.path, upgrade);
      return () => {
        registered.delete(upgrade.path);
      };
    });
    vi.spyOn(ws, 'start').mockImplementation((source, path) => {
      source.addUpgrade({ path, handle: () => undefined });
      source.addUpgrade({ path: path + '/', handle: () => undefined });
    });
    const close = vi.spyOn(ws, 'close');
    const lifecycle = testTool.lifecycle([WsServerHost, OrderSocket]);
    await assert.rejects(lifecycle.start());
    assert.deepEqual([...registered], [[competing.path, competing]]);
    assert.equal(close.mock.calls.length, 1);
  });

  test('[websocket-t190] failed startup stops the relay and closes the mounted provider', async () => {
    const active = vi.fn(() => Promise.resolve());
    const stop = vi.fn(() => Promise.resolve());
    const relay: WsRelay = { start: active, publish: () => Promise.resolve(), stop };
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ relay }).attach();
    const close = vi.spyOn(ws, 'close');

    // A serve hook after the host's fails: the relay started and is stopped.
    @Injectable()
    class Refused {
      @OnServe({ after: [WsServerHost] })
      check(): void {
        assert.equal(active.mock.calls.length, 1);
        throw new Error('injected verification failure');
      }
    }

    await assert.rejects(testTool.lifecycle([WsServerHost, OrderSocket, Refused]).start());
    assert.equal(active.mock.calls.length, 1);
    assert.equal(stop.mock.calls.length, 1);
    assert.equal(close.mock.calls.length, 1);
  });

  test('[websocket-t197] a start that fails its checks never starts the relay: it starts in @OnServe', async () => {
    const active = vi.fn(() => Promise.resolve());
    const relay: WsRelay = {
      start: active,
      publish: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    };
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ relay }).attach();
    const close = vi.spyOn(ws, 'close');

    @Injectable()
    class Refused {
      @OnVerify()
      check(): void {
        throw new Error('injected verification failure');
      }
    }

    await assert.rejects(testTool.lifecycle([WsServerHost, OrderSocket, Refused]).start());
    assert.equal(active.mock.calls.length, 0);
    assert.equal(close.mock.calls.length, 1);
  });

  test('[websocket-t191] a relay that finishes starting after close is stopped', async () => {
    const release = Promise.withResolvers<undefined>();
    let signal: AbortSignal | undefined;
    const start: WsRelay['start'] = (_deliver, given) => {
      signal = given;
      return release.promise;
    };
    const stop = vi.fn(() => Promise.resolve());
    const relay: WsRelay = { start, publish: () => Promise.resolve(), stop };
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ relay }).attach();
    const close = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [OrderSocket] });
    const connecting = wsServer.connectRelay();
    try {
      await vi.waitFor(() => {
        assert.ok(signal);
      });
      await wsServer.close();
      assert.equal(signal?.aborted, true);
      assert.equal(close.mock.calls.length, 1);
    } finally {
      release.resolve(undefined);
      await connecting;
    }
    assert.equal(stop.mock.calls.length, 1);
  });

  test('[websocket-t181] the lifecycle mounts only the controllers of its application, from its container', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    // OtherOrderSocket is defined in the process but not in the application: its type would clash.
    const lifecycle = testTool.lifecycle([WsServerHost, OrderSocket]);
    onTestFinished(async () => {
      await lifecycle.stop();
    });
    await lifecycle.start();
    testMatch.same(wsServer.types, ['orders.create']);
  });
});

describe('answers that cannot be sent', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t68] an answer the socket cannot send is answered with its error; the process goes on', async () => {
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
    assert.equal(answers.length, 2);
    testMatch.same(answers[0], { data: 'created' });
    testMatch.like(answers[1], { error: { name: HIDDEN_ERROR_NAME } });
  });

  test('[websocket-t69] a socket that fails to send never ends the process; the next messages go on', async () => {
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
    testMatch.same(answer, { data: 'created' });
    testMatch.same(sent, ['pong']);
    session.closed(1000, '');
  });
});

/** What the slow handlers of websocket-t70 to websocket-t74 did, in order. */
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

@WsController()
class ClosingSocket {
  @OnMessage('server.close')
  @Output('string')
  async close(): Promise<string> {
    await wsServer.close();
    steps.push('closed from handler');
    return 'closed';
  }

  @OnDisconnect()
  async gone(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 20));
    steps.push('disconnect done');
  }
}

describe('close waits for the running handlers', () => {
  afterEach(async () => {
    release();
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    steps.length = 0;
    sessions.length = 0;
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

  test('[websocket-t70] a message handler and the disconnect handlers finish before the provider closes', async () => {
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
      testMatch.same(steps, ['message started']);
    });
    let isClosed = false;
    const closing = wsServer.close().then(() => {
      isClosed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(isClosed, false);
    release();
    await closing;
    testMatch.same(socket.closes, [1001]);
    testMatch.same(steps, [
      'message started',
      'message done',
      'disconnect done',
      'provider closed',
    ]);
  });

  test('[websocket-t71] a handler that never ends holds the close only for drainTimeoutMs', async () => {
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ drainTimeoutMs: 50 }).attach();
    assert.equal(ws.drainTimeoutMs, 50);
    const closed = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [SlowSocket] });
    connect();
    sessions[0]?.receive({ type: 'orders.slow', data: undefined, answer: () => undefined });
    await vi.waitFor(() => {
      testMatch.same(steps, ['message started']);
    });
    const started = Date.now();
    await wsServer.close();
    assert.ok(Date.now() - started < 1_000);
    assert.equal(closed.mock.calls.length, 1);
    assert.ok(!steps.includes('message done'));
  });

  test('[websocket-t72] a relay that fails to stop still lets the connections and the provider close', async () => {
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
    testMatch.same(socket.closes, [1001]);
    assert.equal(closed.mock.calls.length, 1);
    testMatch.same(steps, ['disconnect done']);
  });

  test('[websocket-t73] a handler that closes the server never waits for itself; the other handlers are still waited for', async () => {
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ drainTimeoutMs: 5_000 }).attach();
    const closed = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [ClosingSocket] });
    const socket = connect();
    const started = Date.now();
    const answered = new Promise<WsAnswer>((resolve) => {
      sessions[0]?.receive({ type: 'server.close', data: undefined, answer: resolve });
    });
    testMatch.same(await answered, { data: 'closed' });
    assert.ok(Date.now() - started < 2_000, String(Date.now() - started));
    testMatch.same(socket.closes, [1001]);
    testMatch.same(steps, ['disconnect done', 'closed from handler']);
    assert.equal(closed.mock.calls.length, 1);
  });

  test('[websocket-t193] a provider that never closes is aborted at the drain deadline', async () => {
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ drainTimeoutMs: 40 }).attach();
    const closing = Promise.withResolvers<undefined>();
    let signal: AbortSignal | undefined;
    vi.spyOn(ws, 'close').mockImplementation((given?: AbortSignal) => {
      signal = given;
      return closing.promise;
    });
    wsServer.mount({ controllers: [SlowSocket] });
    const socket = connect();
    vi.useFakeTimers();
    const logs = logger.$testCapture();
    const stopped = wsServer.close();
    try {
      await vi.advanceTimersByTimeAsync(40);
      assert.equal(signal?.aborted, true);
      await stopped;
      assert.ok(logs.some((entry) => entry.message === 'websocket provider did not close in time'));
      testMatch.same(socket.closes, [1001]);
    } finally {
      closing.resolve(undefined);
      await stopped;
      vi.useRealTimers();
      logger.$testReset();
    }
  });

  test('[websocket-t74] a relay that never stops holds the close only for drainTimeoutMs', async () => {
    const relay: WsRelay = {
      start: () => Promise.resolve(),
      publish: () => Promise.resolve(),
      stop: () => new Promise<void>(() => undefined),
    };
    MemoryHttpProvider.create().attach();
    const ws = FakeWsProvider.create().ws({ relay, drainTimeoutMs: 100 }).attach();
    const closed = vi.spyOn(ws, 'close');
    wsServer.mount({ controllers: [SlowSocket] });
    await wsServer.connectRelay();
    const socket = connect();
    const started = Date.now();
    await wsServer.close();
    assert.ok(Date.now() - started < 1_000, String(Date.now() - started));
    testMatch.same(socket.closes, [1001]);
    assert.equal(closed.mock.calls.length, 1);
  });
});

@WsController()
class AuthSocket {
  @OnAuthenticate()
  authenticated(): void {
    return undefined;
  }
}

describe('authentication settings', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    config.$testReset();
  });

  test('[websocket-t75] on by default with a 10 s deadline; the environment sets them; the setup wins over it', () => {
    assert.throws(
      () => FakeWsProvider.create('bad').ws({ authTimeoutMs: -1 }).attach(),
      testMatch.error({ code: 'leyyo.websocket.invalid-auth-timeout' }),
    );
    assert.throws(
      () => FakeWsProvider.create('half').ws({ authTimeoutMs: 1.5 }).attach(),
      testMatch.error({ code: 'leyyo.websocket.invalid-auth-timeout' }),
    );
    const plain = FakeWsProvider.create('plain').attach();
    testMatch.like(plain, { authTimeoutMs: 10_000, isAuthRequired: true, isAuthStated: false });
    config.load({
      sources: [testTool.source({ WS_AUTH_TIMEOUT_MS: '5000', WS_IS_AUTH_REQUIRED: 'false' })],
    });
    testMatch.like(plain, { authTimeoutMs: 5_000, isAuthRequired: false, isAuthStated: true });
    provider.$testClear('ws');
    const own = FakeWsProvider.create('own')
      .ws({ authTimeoutMs: 0, isAuthRequired: false })
      .attach();
    testMatch.like(own, { authTimeoutMs: 0, isAuthRequired: false, isAuthStated: true });
  });

  test('[websocket-t258] with an @OnAuthenticate handler and no setting, a connection must authenticate first', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [OrderSocket, AuthSocket] });
    const session = wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: {} },
    );
    const ask = (type: string, data?: unknown): Promise<WsAnswer> =>
      new Promise<WsAnswer>((resolve) => {
        session.receive({ type, data, answer: resolve });
      });
    testMatch.like(await ask('orders.create'), {
      error: { name: 'leyyo.websocket.UnauthenticatedConnectionError' },
    });
    await ask('auth', { authorization: 'Bearer x' });
    testMatch.like(await ask('orders.create'), { data: 'created' });
    session.closed(1000, '');
  });

  test('[websocket-t259] a server without an @OnAuthenticate handler is public unless the environment states the requirement', () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    assert.ok(wsServer.mount({ controllers: [OrderSocket] }) !== undefined);
    wsServer.$testReset();
    config.load({ sources: [testTool.source({ WS_IS_AUTH_REQUIRED: 'true' })] });
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.no-authenticate' }),
    );
  });

  test('[websocket-t76] the required mode or a deadline needs an @OnAuthenticate handler', () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().ws({ isAuthRequired: true }).attach();
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.no-authenticate' }),
    );
    wsServer.$testReset();
    provider.$testClear('ws');
    FakeWsProvider.create().ws({ authTimeoutMs: 1_000 }).attach();
    assert.throws(
      () => wsServer.mount({ controllers: [OrderSocket] }),
      testMatch.error({ code: 'leyyo.websocket.no-authenticate' }),
    );
    wsServer.$testReset();
    assert.ok(wsServer.mount({ controllers: [OrderSocket, AuthSocket] }) !== undefined);
  });

  test('[websocket-t77] without an @OnAuthenticate handler an auth message is not taken', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [OrderSocket] });
    const session = wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: {} },
    );
    const answer = await new Promise<WsAnswer>((resolve) => {
      session.receive({ type: 'auth', data: { authorization: 'Bearer x' }, answer: resolve });
    });
    testMatch.like(answer, {
      error: { name: 'leyyo.websocket.MessageNotFoundError', params: { type: 'auth' } },
    });
    session.closed(1000, '');
  });
});

@WsController()
class CredentialSocket {
  @OnAuthenticate()
  authenticated(): void {
    return undefined;
  }

  @OnMessage('credentials.read')
  @NoInput()
  @Output('Record<string, unknown>')
  read(_input: undefined, ctx: HandlerContext): Record<string, unknown> {
    return {
      authorization: ctx.get(CALL_REQUEST).headers['authorization'] ?? null,
      isAuthenticated: ctx.get(WS_CONNECTION).isAuthenticated,
    };
  }
}

describe('credentials', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t184] credentials in the URL never authenticate a connection; only the auth message does', async () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().ws({ isAuthRequired: false }).attach();
    wsServer.mount({ controllers: [CredentialSocket] });
    const session = wsServer.open(
      { send: () => undefined, close: () => undefined },
      {
        path: '/ws',
        query: { authorization: 'Bearer from-url', '--authorization': 'Bearer from-url' },
        headers: {},
      },
    );
    const ask = (type: string, data: unknown): Promise<WsAnswer> =>
      new Promise<WsAnswer>((resolve) => {
        session.receive({ type, data, answer: resolve });
      });
    // The query stays a query: no credential header, no authenticated connection.
    testMatch.same(await ask('credentials.read', undefined), {
      data: { authorization: null, isAuthenticated: false },
    });
    testMatch.same(await ask('auth', { authorization: 'Bearer from-message' }), { data: true });
    testMatch.same(await ask('credentials.read', undefined), {
      data: { authorization: 'Bearer from-message', isAuthenticated: true },
    });
    session.closed(1000, '');
  });
});

describe('handshake', () => {
  test('[websocket-t178] handshakeOf reads a neutral upgrade request: a path or a whole URL, headers in any case, the address', () => {
    testMatch.same(
      handshakeOf({
        url: '/shop/ws?room=a&lang=tr',
        headers: { Origin: 'https://shop.test', 'X-Tenant': ['t1', 't2'], absent: undefined },
        remoteAddress: '10.0.0.7',
      }),
      {
        path: '/shop/ws',
        query: { room: 'a', lang: 'tr' },
        headers: { origin: 'https://shop.test', 'x-tenant': 't1, t2' },
        ip: '10.0.0.7',
        peer: '10.0.0.7',
      },
    );
    // A fetch runtime's whole URL, without a known address: no ip, no peer.
    testMatch.same(handshakeOf({ url: 'https://shop.test/shop/ws', headers: {} }), {
      path: '/shop/ws',
      query: {},
      headers: {},
    });
  });
});
