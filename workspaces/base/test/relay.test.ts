import { afterEach, describe, expect, it } from 'vitest';
import { defineAslRules, DeveloperError, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnConnect,
  WsController,
  wsServer,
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
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('[4.1] relay', () => {
  it('[4.1.1] without a relay, broadcast reaches the connections of this process', async () => {
    await mount(undefined);
    const sent = await connect();
    await wsServer.broadcast('all', { n: 1 });
    expect(sent).toEqual([{ type: 'all', data: { n: 1 } }]);
  });

  it('[4.1.2] with a relay, broadcast and toRoom go to it and arrive when it delivers', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    const sent = await connect();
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

  it('[4.1.4] a relayed message of another shape is dropped, never sent to the connections', async () => {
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
      { type: 'error', data: { name: 'InternalError' } },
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
      expect(() => relay.deliver?.(message as WsRelayMessage)).not.toThrow();
    }
    expect(sent).toEqual([]);
    relay.deliver?.({ type: 'all', data: { n: 1 } });
    relay.deliver?.({ type: 'orders.changed' } as WsRelayMessage);
    expect(sent).toEqual([
      { type: 'all', data: { n: 1 } },
      { type: 'orders.changed', data: undefined },
    ]);
  });

  it('[4.1.5] a type the pods would refuse from the relay is refused when it is sent', async () => {
    const relay = new RecordingRelay();
    await mount(relay);
    await expect(wsServer.broadcast('error', { n: 1 })).rejects.toBeInstanceOf(DeveloperError);
    await expect(wsServer.toRoom('users.bob', 'Orders Changed', 1)).rejects.toMatchObject({
      code: 'leyyo.websocket.invalid-type',
    });
    expect(relay.published).toEqual([]);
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
    // Only a trusted caller's baggage is read (`isBaggageTrusted`).
    FakeWsProvider.create().ws({ isBaggageTrusted: true }).attach();
    wsServer.mount({ controllers: [TenantSocket] });
    wsServer.open(
      { send: () => undefined, close: () => undefined },
      { path: '/ws', query: {}, headers: { baggage: 'test.ws.Tenant.tenantId=%22t-2%22' } },
    );
    await expect.poll(() => seenTenants).toEqual(['t-2']);
  });
});

const seenTenants: (string | undefined)[] = [];
