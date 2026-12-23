import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  DeveloperError,
  Injectable,
  logger,
  OnBootstrap,
  OnReady,
  provider,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';
import { type WsRelay, wsServer, WsServerHost } from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** What the relay of this file did, in order. */
const calls: string[] = [];

/** How the relay of a test starts; set by the test before the attach. */
const relaying: { fail: Error | undefined } = { fail: undefined };

/** A relay that notes its start and stop; its start may fail. */
const relay: WsRelay = {
  start: () => {
    calls.push('relay:start');
    return relaying.fail === undefined ? Promise.resolve() : Promise.reject(relaying.fail);
  },
  publish: () => Promise.resolve(),
  stop: () => {
    calls.push('relay:stop');
    return Promise.resolve();
  },
};

/** What the application's hooks of a test do; set by the test before the start. */
const steps: { bootstrap: () => void; ready: () => void } = {
  bootstrap: () => undefined,
  ready: () => undefined,
};

/** An application class whose hooks run after the host's. */
@Injectable()
class AppSetup {
  @OnBootstrap()
  attach(): void {
    steps.bootstrap();
  }

  @OnReady({ after: [WsServerHost] })
  use(): void {
    steps.ready();
  }
}

/** An application class whose ready hook says it runs before `WsServerHost`. */
@Injectable()
class EarlySetup {
  @OnReady({ before: [WsServerHost] })
  attach(): void {
    FakeWsProvider.create().attach();
  }
}

const HOSTS = [WsServerHost, AppSetup];

afterEach(async () => {
  await testResets.$testRun();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  calls.length = 0;
  relaying.fail = undefined;
  steps.bootstrap = () => undefined;
  steps.ready = () => undefined;
  vi.restoreAllMocks();
});

describe('a server attached after the WebSocket host mounted (record-39)', () => {
  test('[websocket-t222] a server attached in a bootstrap hook is mounted by the host, which mounts at ready: checked, its relay started at serve, closed at the stop', async () => {
    const infra = testTool.infra();
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    let ws: FakeWsProvider | undefined;
    let closed = (): number => 0;
    steps.bootstrap = () => {
      ws = FakeWsProvider.create().ws({ relay }).attach();
      const close = vi.spyOn(ws, 'close');
      closed = () => close.mock.calls.length;
    };
    steps.ready = () => {
      calls.push(`ready:${String(ws?.started)}`);
    };
    const lifecycle = testTool.lifecycle(HOSTS);
    await lifecycle.start();
    try {
      const check = infra.checks.get('websocket-fake');
      assert.equal(check?.critical, false);
      assert.equal(await check.check(new AbortController().signal), undefined);
    } finally {
      await lifecycle.stop();
    }
    testMatch.same(calls, ['ready:/orders-api/ws', 'relay:start', 'relay:stop']);
    assert.equal(closed(), 1);
  });

  test('[websocket-t223] a server attached in a ready hook after the host is mounted in the attach, once, has its health check, starts its relay at serve and closes at the stop', async () => {
    const infra = testTool.infra();
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    let closed = (): number => 0;
    steps.ready = () => {
      const setup = FakeWsProvider.create().ws({ relay });
      const ws = setup.attach();
      const close = vi.spyOn(ws, 'close');
      closed = () => close.mock.calls.length;
      // Mounted and registered in the attach itself; the relay waits for serve.
      calls.push(
        `mounted:${String(ws.started)}`,
        `check:${String(infra.checks.has('websocket-fake'))}`,
      );
    };
    const lifecycle = testTool.lifecycle(HOSTS);
    await lifecycle.start();
    try {
      const check = infra.checks.get('websocket-fake');
      assert.equal(check?.critical, false);
      assert.equal(await check.check(new AbortController().signal), undefined);
      // A connection opens on it as on one attached in time.
      const session = wsServer.open(
        { send: () => undefined, close: () => undefined },
        { path: '/orders-api/ws', query: {}, headers: {} },
      );
      assert.equal(typeof session.receive, 'function');
    } finally {
      await lifecycle.stop();
    }
    testMatch.same(calls, ['mounted:/orders-api/ws', 'check:true', 'relay:start', 'relay:stop']);
    assert.equal(closed(), 1);
  });

  test('[websocket-t224] a late server whose relay is refused fails the start at serve of the host; one without an HTTP server is refused in its attach', async () => {
    MemoryHttpProvider.create().attach();
    const refused = new DeveloperError('leyyo.websocket.test-relay', 'The relay is set up wrong');
    relaying.fail = refused;
    steps.ready = () => {
      FakeWsProvider.create().ws({ relay }).attach();
    };
    const lifecycle = testTool.lifecycle(HOSTS);
    const error = await testTool.rejectionOf(lifecycle.start());
    // A developer error of a hook reaches the caller of the start as it is.
    assert.equal(error, refused);
    testMatch.same(calls, ['relay:start']);
    assert.equal(lifecycle.state, 'failed');
    await testResets.$testRun();
    provider.$testClear('ws');
    provider.$testClear('http-server');

    const host = new WsServerHost();
    host.start();
    assert.throws(
      () => FakeWsProvider.create().attach(),
      testMatch.error({ code: 'leyyo.websocket.no-http-server' }),
    );
    await host.stop();
  });

  test('[websocket-t225] a server attached while the application runs is mounted and checked, and its relay starts at once; a relay that is refused is logged as an error', async () => {
    const infra = testTool.infra();
    MemoryHttpProvider.create().http({ contextPath: 'orders-api' }).attach();
    const lifecycle = testTool.lifecycle(HOSTS);
    await lifecycle.start();
    try {
      const ws = FakeWsProvider.create().ws({ relay }).attach();
      assert.equal(ws.started, '/orders-api/ws');
      assert.ok(infra.checks.has('websocket-fake'));
      await testTool.until(() => calls.includes('relay:start'));
      const check = infra.checks.get('websocket-fake');
      await testTool.until(async () => {
        try {
          await check?.check(new AbortController().signal);
          return true;
        } catch {
          return false;
        }
      });
    } finally {
      await lifecycle.stop();
    }
    testMatch.same(calls, ['relay:start', 'relay:stop']);
    calls.length = 0;
    await testResets.$testRun();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    MemoryHttpProvider.create().attach();

    const again = testTool.lifecycle(HOSTS);
    await again.start();
    const lines = logger.$testCapture();
    try {
      relaying.fail = new DeveloperError('leyyo.websocket.test-relay', 'The relay is set up wrong');
      FakeWsProvider.create().ws({ relay }).attach();
      await testTool.until(() =>
        lines.some(
          (line) =>
            line.message ===
            'A WebSocket server attached after the start failed to start its relay',
        ),
      );
    } finally {
      await again.stop();
    }
  });

  test('[websocket-t226] a server attached in time, or in a ready hook that says before: [WsServerHost], is mounted once; one attached after the stop is not mounted', async () => {
    MemoryHttpProvider.create().attach();
    const mount = vi.spyOn(wsServer, 'mount');
    const lifecycle = testTool.lifecycle([WsServerHost, EarlySetup]);
    await lifecycle.start();
    const early = provider.get(FakeWsProvider);
    await lifecycle.stop();
    assert.equal(early.started, '/ws');
    assert.equal(mount.mock.calls.length, 1);
    mount.mockClear();
    await testResets.$testRun();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    MemoryHttpProvider.create().attach();

    const inTime = FakeWsProvider.create().attach();
    const host = new WsServerHost();
    host.start();
    await host.serve();
    await host.stop();
    assert.equal(inTime.started, '/ws');
    assert.equal(mount.mock.calls.length, 1);
    mount.mockClear();
    await testResets.$testRun();
    provider.$testClear('ws');

    // The watch ended with the stop.
    const after = FakeWsProvider.create().attach();
    assert.equal(after.started, undefined);
    assert.equal(mount.mock.calls.length, 0);
  });

  test('[websocket-t227] a host by hand mounts a late server in its attach and starts its relay at serve; a test reset ends the watch', async () => {
    MemoryHttpProvider.create().attach();
    const host = new WsServerHost();
    host.start();
    const ws = FakeWsProvider.create().ws({ relay }).attach();
    assert.equal(ws.started, '/ws');
    testMatch.same(calls, []);
    await host.serve();
    testMatch.same(calls, ['relay:start']);
    await host.stop();
    testMatch.same(calls, ['relay:start', 'relay:stop']);
    calls.length = 0;
    await testResets.$testRun();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    MemoryHttpProvider.create().attach();

    new WsServerHost().start();
    await testResets.$testRun();
    const unwatched = FakeWsProvider.create().attach();
    assert.equal(unwatched.started, undefined);
  });
});
