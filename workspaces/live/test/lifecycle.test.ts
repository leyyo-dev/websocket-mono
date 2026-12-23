import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  defineCheck,
  Field,
  hub,
  NoInput,
  provider,
  UnauthorizedError,
  type HandlerContext,
  type HubTopics,
} from '@leyyo/core';
import { Entity, entityContext, repositories, type Repo } from '@leyyo/entity';
import { EntityOutbox } from '@leyyo/entity/outbox';
import { drainOutbox, repoOf, type DrainableOutbox } from '@leyyo/entity/testing';
import { outboxes, outboxTargets } from '@leyyo/outbox';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnAuthenticate, WsController, wsServer } from '@leyyo/websocket';
import { wsLive } from '@leyyo/websocket-live';
import { WsLibProvider } from '@leyyo/websocket-ws';
import { connectLive, type LiveClient } from './client.ts';

/** An entity whose repository is made before the plug is mounted. */
@Entity('shop.Order')
class Order {
  @Field('leyyo.core.PlainText')
  id!: string;
  @Field('leyyo.core.PlainText')
  status!: string;
}

/** An entity whose repository is made after the plug was mounted. */
@Entity('shop.Invoice')
class Invoice {
  @Field('leyyo.core.PlainText')
  id!: string;
}

/** An entity of the process no live topic names. */
@Entity('shop.Note')
class Note {
  @Field('leyyo.core.PlainText')
  id!: string;
}

const tokenDef = defineCheck({
  fqn: 'leyyo.websocket.live.test.LifecycleToken',
  contexts: ['ws'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    if (ctx.find(CALL_REQUEST)?.headers['authorization'] !== 'Bearer ada') {
      return false;
    }
    ctx.set(AUTH_CLAIMS, { sub: 'ada' });
    return true;
  },
});
const LifecycleToken = tokenDef.factory(() => tokenDef.decorate());

@WsController()
class LifecycleSocket {
  @OnAuthenticate()
  @LifecycleToken()
  @NoInput()
  authenticated(): void {
    return undefined;
  }
}

/** Hands a message of a topic to the hub, as a broker does. */
let publish: (topic: string, data: unknown) => Promise<void> = () => Promise.resolve();
const topics: HubTopics = {
  subscribe: (_list, handler) => {
    publish = (topic, data) => handler(topic, undefined, data);
    return Promise.resolve(() => Promise.resolve());
  },
};

const permission = { action: 'list', resource: 'shop.Order' };

describe('Live as the reader of lifecycle events', () => {
  let url = '';
  let orders: Repo;
  let notes: Repo;
  let relay: DrainableOutbox;
  const open = async (): Promise<LiveClient> => {
    const client = await connectLive(url);
    testMatch.like(await client.request('auth', { authorization: 'Bearer ada' }), { data: true });
    return client;
  };

  beforeAll(async () => {
    await MemoryRecordStore.create().attach().connect();
    entityContext.use({ client: () => 'shop-web', user: () => 'ada' });
    orders = repoOf(Order, { collection: 'orders', ids: 'given' });
    notes = repoOf(Note, { collection: 'notes', ids: 'given' });
    // The carrier: the relay hands every event of the outbox to the hub, as a broker would. It
    // declares no reader itself.
    relay = EntityOutbox.create()
      .configure({ handlers: [{ handle: (topic, data) => publish(topic, data) }] })
      .attach();
    const http = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', contextPath: 'shop' })
      .attach();
    WsLibProvider.create()
      .ws({
        path: '/ws',
        authCloseCode: 4401,
        plugs: [
          wsLive({
            events: {
              topics: {
                'shop.order.record-updated': { permission },
                'shop.invoice.record-removed': { permission },
                'shop.stock.level-changed': { permission },
              },
            },
          }),
        ],
      })
      .attach();
    hub.useTopics(topics);
    wsServer.mount({ controllers: [LifecycleSocket] });
    await hub.start();
    await hub.whenSynced();
    const address = await http.listen();
    url = `ws://127.0.0.1:${String(address.port)}/shop/ws`;
  });

  afterAll(async () => {
    await wsServer.close();
    wsServer.$testReset();
    await hub.stop();
    hub.$testReset();
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    outboxes.$testReset();
    outboxTargets.$testReset();
    recordStores.$testReset();
    repositories.$testReset();
    entityContext.$testReset();
  });

  test('[websocket-t228] a write of a repository reaches the subscribed client: the mounted plug is the only reader of its declared lifecycle topics', async () => {
    await vi.waitFor(() => {
      assert.equal(orders.hasLifecycle('record-updated'), true);
    });
    // Only what a topic names: no other event of the entity, no other entity.
    assert.equal(orders.hasLifecycle('record-created'), false);
    assert.equal(orders.hasLifecycle('record-removed'), false);
    assert.equal(notes.hasLifecycle('record-updated'), false);
    const ada = await open();
    await ada.request('subscribe', { topics: ['shop.order.record-updated'] });
    await orders.insert({ id: 'o1', status: 'open' });
    const arrived = ada.next('shop.order.record-updated');
    await orders.update('o1', { status: 'paid' });
    await drainOutbox(relay);
    const frame = await arrived;
    testMatch.like(frame, { type: 'shop.order.record-updated', data: { id: 'o1' } });
    assert.equal(typeof (frame.data as { revision: unknown }).revision, 'number');
    assert.equal(ada.pushed.length, 1);
    ada.close();
  });

  test('[websocket-t229] a repository made after the mount is declared when it is made', async () => {
    const invoices = repoOf(Invoice, { collection: 'invoices', ids: 'given' });
    assert.equal(invoices.hasLifecycle('record-removed'), true);
    assert.equal(invoices.hasLifecycle('record-updated'), false);
    const ada = await open();
    await ada.request('subscribe', { topics: ['shop.invoice.record-removed'] });
    await invoices.insert({ id: 'i1' });
    const arrived = ada.next('shop.invoice.record-removed');
    await invoices.remove('i1');
    await drainOutbox(relay);
    testMatch.like(await arrived, { type: 'shop.invoice.record-removed', data: { id: 'i1' } });
    ada.close();
  });

  test('[websocket-t230] closing the server drops the declared readers: a write leaves no event again', async () => {
    await drainOutbox(relay);
    const heard: string[] = [];
    const before = publish;
    publish = (topic, data) => {
      heard.push(topic);
      return before(topic, data);
    };
    await wsServer.close();
    assert.equal(orders.hasLifecycle('record-updated'), false);
    assert.equal(repositories.findByFqn('shop.Invoice')?.hasLifecycle('record-removed'), false);
    await orders.update('o1', { status: 'sent' });
    await drainOutbox(relay);
    testMatch.same(heard, []);
  });
});
