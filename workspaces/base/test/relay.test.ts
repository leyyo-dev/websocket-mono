import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  defineAslRules,
  DeveloperError,
  HIDDEN_ERROR_NAME,
  logger,
  provider,
  ServiceUnavailableError,
  testResets,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnConnect,
  WsController,
  WsRelayUnavailableError,
  wsServer,
  WsServerHost,
  WsServerUnavailableError,
  type WsRelay,
  type WsRelayMessage,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** A relay that keeps what it was given; `echo` hands it back like a pub/sub would. */
class RecordingRelay implements WsRelay {
  readonly published: WsRelayMessage[] = [];
  deliver: ((message: WsRelayMessage) => void) | undefined;
  isStopped = false;

  start(deliver: (message: WsRelayMessage) => void): Promise<void> {
    this.deliver = deliver;
    return Promise.resolve();
  }

  publish(message: WsRelayMessage): Promise<void> {
    this.published.push(message);
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.isStopped = true;
    return Promise.resolve();
  }

  echo(): void {
    for (const message of this.published.splice(0)) {
      this.deliver?.(message);
    }
  }
}

/**
 * Opens a connection with a socket that records what it is sent, once its connect handlers ran:
 * only then do broadcasts reach it.
 */
async function connect(): Promise<{ type: string; data: unknown }[]> {
  const sent: { type: string; data: unknown }[] = [];
  wsServer.open(
    {
      send: (type, data) => {
        sent.push({ type, data });
      },
      close: () => undefined,
    },
    { path: '/ws', query: {}, headers: {} },
  );
  await testTool.flush();
  return sent;
}

/** Mounts a fake provider with the relay on a memory HTTP server. */
async function mount(relay: WsRelay | undefined): Promise<void> {
  MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
  FakeWsProvider.create()
    .ws(relay === undefined ? {} : { relay })
    .attach();
  wsServer.mount({ controllers: [] });
  await wsServer.connectRelay();
}

afterEach(async () => {
  logger.$testReset();
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('relay', () => {
  test('[websocket-t53] without a relay, broadcast reaches the connections of this process', async () => {
    await mount(undefined);
    const sent = await connect();
    await wsServer.broadcast('all', { n: 1 });
    testMatch.same(sent, [{ type: 'all', data: { n: 1 } }]);
  });

  test('[websocket-t54] with a relay, broadcast and toRoom go to it and arrive when it delivers', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const sent = await connect();
    await wsServer.broadcast('all', { n: 1 });
    await wsServer.toRoom('users.bob', 'news', { to: 'bob' });
    testMatch.same(relay.published, [
      { type: 'all', data: { n: 1 } },
      { room: 'users.bob', type: 'news', data: { to: 'bob' } },
    ]);
    testMatch.same(sent, []);
    relay.echo();
    testMatch.same(sent, [{ type: 'all', data: { n: 1 } }]);
  });

  test('[websocket-t55] the relay is started once and stopped when the server closes', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const deliver = relay.deliver;
    await wsServer.connectRelay();
    assert.equal(relay.deliver, deliver);
    await wsServer.close();
    assert.equal(relay.isStopped, true);
  });

  test('[websocket-t56] a relayed message of another shape is dropped, never sent to the connections', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const sent = await connect();
    const deep: Record<string, unknown> = {};
    let level = deep;
    for (let index = 0; index < 100; index += 1) {
      const next: Record<string, unknown> = {};
      level['n'] = next;
      level = next;
    }
    const wrong: unknown[] = [
      null,
      'all',
      ['all'],
      {},
      { type: 5, data: 1 },
      { type: '', data: 1 },
      { type: 'Not A Type', data: 1 },
      { type: 'error', data: { name: HIDDEN_ERROR_NAME } },
      { type: 'pong', data: null },
      { type: 'all', data: 1, extra: true },
      { type: 'all', data: 1, room: 7 },
      { type: 'all', data: () => 1 },
      { type: 'all', data: new Date() },
      { type: 'all', data: Number.NaN },
      { type: 'all', data: deep },
      { type: 'all', data: 'x'.repeat(1_048_577) },
    ];
    for (const message of wrong) {
      assert.doesNotThrow(() => relay.deliver?.(message as WsRelayMessage));
    }
    testMatch.same(sent, []);
    relay.deliver?.({ type: 'all', data: { n: 1 } });
    relay.deliver?.({ type: 'orders.changed' } as WsRelayMessage);
    testMatch.same(sent, [
      { type: 'all', data: { n: 1 } },
      { type: 'orders.changed', data: undefined },
    ]);
  });

  test('[websocket-t57] a type the pods would refuse from the relay is refused when it is sent', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    await assert.rejects(wsServer.broadcast('error', { n: 1 }), DeveloperError);
    await assert.rejects(
      wsServer.toRoom('users.bob', 'Orders Changed', 1),
      testMatch.error({
        code: 'leyyo.websocket.invalid-type',
      }),
    );
    testMatch.same(relay.published, []);
  });

  test('[websocket-t58] a relay that cannot start lets the start go on; messages reach this pod with a warning, and it is tried again until it starts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const relay = new RecordingRelay();
      let failures = 2;
      const start = relay.start.bind(relay);
      relay.start = (deliver) => {
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new ServiceUnavailableError({ op: 'subscribe' }));
        }
        return start(deliver);
      };
      const lines = logger.$testCapture();
      const warned = (start: string): number =>
        lines.filter((l) => l.message.startsWith(start)).length;
      await mount(relay);
      assert.equal(relay.deliver, undefined);
      const sent = await connect();
      await wsServer.broadcast('all', { n: 1 });
      await wsServer.broadcast('all', { n: 2 });
      testMatch.same(sent, [
        { type: 'all', data: { n: 1 } },
        { type: 'all', data: { n: 2 } },
      ]);
      testMatch.same(relay.published, []);
      // One warning per failed start, one for the messages that stayed on this pod.
      assert.equal(warned('a websocket message reached only this pod'), 1);
      // 1 s, then 2 s, each spread by 20 % at most.
      await vi.advanceTimersByTimeAsync(1200);
      assert.equal(relay.deliver, undefined);
      await vi.advanceTimersByTimeAsync(2400);
      assert.notEqual(relay.deliver, undefined);
      assert.equal(warned('the websocket relay could not start'), 2);
      // The error goes as the error of the line, never into its fields (log.5.5).
      const failed = lines.filter((l) =>
        l.message.startsWith('the websocket relay could not start'),
      );
      assert.ok(failed.every((l) => l.error !== undefined && l.fields?.['error'] === undefined));
      await wsServer.broadcast('all', { n: 3 });
      testMatch.same(relay.published, [{ type: 'all', data: { n: 3 } }]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('[websocket-t59] a relay set up wrong fails the start and is not tried again; a closed server stops the tries', async () => {
    vi.useFakeTimers();
    try {
      const wrong = new RecordingRelay();
      let tries = 0;
      wrong.start = () => {
        tries += 1;
        return Promise.reject(new DeveloperError('test.ws.no-channel', 'no channel'));
      };
      await assert.rejects(mount(wrong), DeveloperError);
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(tries, 1);
      await wsServer.close();
      wsServer.$testReset();
      provider.$testClear('ws');
      provider.$testClear('http-server');
      const down = new RecordingRelay();
      let downTries = 0;
      down.start = () => {
        downTries += 1;
        return Promise.reject(new ServiceUnavailableError({ op: 'subscribe' }));
      };
      await mount(down);
      await wsServer.close();
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(downTries, 1);
    } finally {
      vi.useRealTimers();
    }
  });
});

/** A propagated context field, as a service declares one. */
const wsTenant = defineAslRules<{ tenantId: string }>('test.ws.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

describe('propagation', () => {
  test('[websocket-t60] the baggage of the handshake is in the connection context', async () => {
    @WsController()
    class TenantSocket {
      @OnConnect()
      connected(): void {
        seenTenants.push(wsTenant.tenantId);
      }
    }
    MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
    // Only a trusted caller's baggage is read (`isBaggageTrusted`).
    FakeWsProvider.create().ws({ isBaggageTrusted: true }).attach();
    wsServer.mount({ controllers: [TenantSocket] });
    wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: { baggage: 'test.ws.Tenant.tenantId=%22t-2%22' } },
    );
    await vi.waitFor(() => {
      testMatch.same(seenTenants, ['t-2']);
    });
  });

  test('[websocket-t61] without isBaggageTrusted, PROPAGATION_TRUSTED_KINDS with ws decides', async () => {
    @WsController()
    class TenantSocket {
      @OnConnect()
      connected(): void {
        seenTenants.push(wsTenant.tenantId);
      }
    }
    onTestFinished(() => {
      config.$testReset();
    });
    seenTenants.length = 0;
    MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
    FakeWsProvider.create().ws({}).attach();
    wsServer.mount({ controllers: [TenantSocket] });
    const connect = (tenant: string) =>
      wsServer.open(
        { send: () => undefined, close: () => undefined },
        { path: '/ws', query: {}, headers: { baggage: `test.ws.Tenant.tenantId=%22${tenant}%22` } },
      );
    config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event' }, 'env')] });
    connect('t-3');
    await vi.waitFor(() => {
      testMatch.same(seenTenants, [undefined]);
    });
    config.$testReset();
    config.load({ sources: [testTool.source({ PROPAGATION_TRUSTED_KINDS: 'event;ws' }, 'env')] });
    connect('t-4');
    await vi.waitFor(() => {
      testMatch.same(seenTenants, [undefined, 't-4']);
    });
  });
});

const seenTenants: (string | undefined)[] = [];

describe('health check', () => {
  test('[websocket-t62] the host registers a non-critical check once; it fails while the relay has not started and while no server runs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const infra = testTool.infra();
      const relay = new RecordingRelay();
      let failures = 1;
      const start = relay.start.bind(relay);
      relay.start = (deliver) => {
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new ServiceUnavailableError({ op: 'subscribe' }));
        }
        return start(deliver);
      };
      logger.$testCapture();
      MemoryHttpProvider.create().attach();
      FakeWsProvider.create('live').ws({ relay }).attach();
      const host = new WsServerHost();
      host.start();
      await host.serve();
      const check = infra.checks.get('websocket-live');
      assert.equal(check?.critical, false);
      const signal = new AbortController().signal;
      await assert.rejects(check.check(signal), WsRelayUnavailableError);
      await vi.advanceTimersByTimeAsync(1200);
      await check.check(signal);
      await host.stop();
      await assert.rejects(check.check(signal), WsServerUnavailableError);
      assert.deepEqual([...infra.checks.keys()], ['websocket-live']);
    } finally {
      vi.useRealTimers();
      await testResets.$testRun();
    }
  });
});
