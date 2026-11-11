import { afterEach, describe, expect, it } from 'vitest';
import { defineAslRules, provider, type ProviderFactory } from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnConnect,
  WsController,
  WsProvider,
  wsServer,
  WsSetup,
  type WsRelay,
  type WsRelayMessage,
  type WsSetupOptions,
} from '@leyyo/websocket';

/** A provider that takes no upgrades; the tests open connections on the server themselves. */
class FakeWsProvider extends WsProvider<undefined> {
  readonly native = undefined;
  readonly library = 'fake';

  static create(): WsSetup<FakeWsProvider> {
    const factory: ProviderFactory<FakeWsProvider, WsSetupOptions> = (o, n) =>
      new FakeWsProvider(n, o);
    return new WsSetup(undefined, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<WsSetupOptions>) {
    super('fake', name, options.ws);
  }

  start(): void {
    // Connections come from wsServer.open in the tests.
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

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

/** Opens a connection with a socket that records what it is sent. */
function connect(): { type: string; data: unknown }[] {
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
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('[4.1] relay', () => {
  it('[4.1.1] without a relay, broadcast reaches the connections of this process', async () => {
    await mount(undefined);
    const sent = connect();
    await wsServer.broadcast('all', { n: 1 });
    expect(sent).toEqual([{ type: 'all', data: { n: 1 } }]);
  });

  it('[4.1.2] with a relay, broadcast and toRoom go to it and arrive when it delivers', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const sent = connect();
    await wsServer.broadcast('all', { n: 1 });
    await wsServer.toRoom('users.bob', 'news', { to: 'bob' });
    expect(relay.published).toEqual([
      { type: 'all', data: { n: 1 } },
      { room: 'users.bob', type: 'news', data: { to: 'bob' } },
    ]);
    expect(sent).toEqual([]);
    relay.echo();
    expect(sent).toEqual([{ type: 'all', data: { n: 1 } }]);
  });

  it('[4.1.3] the relay is started once and stopped when the server closes', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const deliver = relay.deliver;
    await wsServer.connectRelay();
    expect(relay.deliver).toBe(deliver);
    await wsServer.close();
    expect(relay.isStopped).toBe(true);
  });
});

/** A propagated context field, as a service declares one. */
const wsTenant = defineAslRules<{ tenantId: string }>('test.ws.Tenant', {
  tenantId: { type: 'text', propagate: true },
});

describe('[4.2] propagation', () => {
  it('[4.2.1] the baggage of the handshake is in the connection context', async () => {
    @WsController()
    class TenantSocket {
      @OnConnect()
      connected(): void {
        seenTenants.push(wsTenant.tenantId);
      }
    }
    MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [TenantSocket] });
    wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: { baggage: 'test.ws.Tenant.tenantId=%22t-2%22' } },
    );
    await expect.poll(() => seenTenants).toEqual(['t-2']);
  });
});

const seenTenants: (string | undefined)[] = [];
