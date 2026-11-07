import { afterEach, describe, expect, it } from 'vitest';
import { container, DeveloperError, systemInfo, token } from '@leyyo/core';
import { pubSubs, type PubSub } from '@leyyo/pubsub';
import { MemoryPubSub } from '@leyyo/pubsub/testing';
import type { WsRelayMessage } from '@leyyo/websocket';
import { pubSubRelay } from '@leyyo/websocket-pubsub';

afterEach(() => {
  pubSubs.$testReset();
});

/** A connected memory pub/sub. */
async function open(name?: string): Promise<MemoryPubSub> {
  const pubsub = MemoryPubSub.create(name).attach();
  await pubsub.connect();
  return pubsub;
}

describe('[2.1] pub/sub relay', () => {
  it('[2.1.1] every pod gets what any pod publishes, itself included', async () => {
    const pubsub = await open();
    const podA: WsRelayMessage[] = [];
    const podB: WsRelayMessage[] = [];
    const relayA = pubSubRelay();
    const relayB = pubSubRelay();
    await relayA.start((m) => podA.push(m));
    await relayB.start((m) => podB.push(m));
    await relayA.publish({ type: 'all', data: { n: 1 } });
    await relayB.publish({ room: 'users.bob', type: 'news', data: { to: 'bob' } });
    await pubsub.drain();
    const expected = [
      { type: 'all', data: { n: 1 } },
      { room: 'users.bob', type: 'news', data: { to: 'bob' } },
    ];
    expect(podA).toEqual(expected);
    expect(podB).toEqual(expected);
    await relayA.stop();
    await relayB.stop();
  });

  it('[2.1.2] the channel is the service channel or the given one; the connection by its name', async () => {
    const events = await open('events');
    const service = (systemInfo.serviceName ?? 'service').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    expect(pubSubRelay().channel).toBe(`${service}.ws-message-sent`);
    const relay = pubSubRelay({ pubsub: 'events', channel: 'orders.ws-message-sent' });
    await relay.start(() => undefined);
    await relay.publish({ type: 'all', data: 1 });
    expect([...events.native.keys()]).toEqual(['orders.ws-message-sent']);
    await relay.stop();
  });

  it('[2.1.3] publishing before start, or without a connection, is a developer error', async () => {
    await expect(pubSubRelay().publish({ type: 'all', data: 1 })).rejects.toThrow(DeveloperError);
    await expect(pubSubRelay({ pubsub: 'missing' }).start(() => undefined)).rejects.toThrow(
      expect.objectContaining({ code: 'leyyo.pubsub.not-found' }),
    );
  });

  it('[2.1.4] the connection may come through a DI token; something else is refused', async () => {
    const events = await open('by-token');
    const good = token<PubSub>('test.ws.pubsub.Events');
    const bad = token<PubSub>('test.ws.pubsub.NotAPubSub');
    container.provide(good, { useValue: events });
    container.provide(bad, { useValue: {} as PubSub });
    const relay = pubSubRelay({ pubsub: good, channel: 'orders.ws-message-sent' });
    await relay.start(() => undefined);
    await relay.publish({ type: 'all', data: 1 });
    expect([...events.native.keys()]).toEqual(['orders.ws-message-sent']);
    await relay.stop();
    await expect(pubSubRelay({ pubsub: bad }).start(() => undefined)).rejects.toThrow(
      expect.objectContaining({ code: 'leyyo.websocket.pubsub.not-a-pubsub' }),
    );
  });
});
