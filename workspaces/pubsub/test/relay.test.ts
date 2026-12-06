import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  config,
  container,
  DeveloperError,
  developerWarnings,
  hubSigning,
  logger,
  systemInfo,
  token,
} from '@leyyo/core';
import { pubsubs, type PubsubBase, type Subscription, PubsubUnavailableError } from '@leyyo/pubsub';
import { PubsubMemory } from '@leyyo/pubsub/testing';
import type { WsRelayMessage } from '@leyyo/websocket';
import { pubsubRelay } from '@leyyo/websocket-pubsub';

afterEach(() => {
  pubsubs.$testReset();
  config.$testReset();
  hubSigning.$testReset();
  logger.$testReset();
  developerWarnings.$testReset();
});

/** The opt-in of the tests that are not about signing: a relay without a key. */
const UNSIGNED = { isUnsignedAllowed: true } as const;

/** A connected memory pub/sub. */
async function open(name?: string): Promise<PubsubMemory> {
  const pubsub = PubsubMemory.create(name).configure({}).attach();
  await pubsub.connect();
  return pubsub;
}

describe('pub/sub relay', () => {
  test('[websocket-t192] stopping a pending relay releases a subscription even if it completes late', async () => {
    const pubsub = await open();
    const pending = Promise.withResolvers<Subscription>();
    const subscribe = vi.spyOn(pubsub, 'subscribe').mockReturnValueOnce(pending.promise);
    const relay = pubsubRelay(UNSIGNED);
    const cleanup = vi.fn(() => Promise.resolve());
    const starting = relay.start(() => undefined);
    const rejected = assert.rejects(starting, { name: 'AbortError' });
    try {
      await vi.waitFor(() => {
        assert.equal(subscribe.mock.calls.length, 1);
      });
      await relay.stop();
      await rejected;
      pending.resolve({ channels: ['orders.ws-message-sent'], stop: cleanup });
      await vi.waitFor(() => {
        assert.equal(cleanup.mock.calls.length, 1);
      });
      await assert.rejects(relay.publish({ type: 'all', data: 1 }), DeveloperError);
    } finally {
      subscribe.mockRestore();
      await pubsub.close();
    }
  });

  test('[websocket-t78] every pod gets what any pod publishes, itself included', async () => {
    const pubsub = await open();
    const podA: WsRelayMessage[] = [];
    const podB: WsRelayMessage[] = [];
    const relayA = pubsubRelay(UNSIGNED);
    const relayB = pubsubRelay(UNSIGNED);
    await relayA.start((m) => podA.push(m));
    await relayB.start((m) => podB.push(m));
    await relayA.publish({ type: 'all', data: { n: 1 } });
    await relayB.publish({ room: 'users.bob', type: 'news', data: { to: 'bob' } });
    await pubsub.drain();
    const expected = [
      { type: 'all', data: { n: 1 } },
      { room: 'users.bob', type: 'news', data: { to: 'bob' } },
    ];
    testMatch.same(podA, expected);
    testMatch.same(podB, expected);
    await relayA.stop();
    await relayB.stop();
  });

  test('[websocket-t79] the channel is the service channel or the given one; the connection by its name', async () => {
    const events = await open('events');
    const service = (systemInfo.serviceName ?? 'service').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    assert.equal(pubsubRelay().channel, `${service}.ws-message-sent`);
    const relay = pubsubRelay({ ...UNSIGNED, pubsub: 'events', channel: 'orders.ws-message-sent' });
    await relay.start(() => undefined);
    await relay.publish({ type: 'all', data: 1 });
    testMatch.same([...events.native.keys()], ['orders.ws-message-sent']);
    await relay.stop();
  });

  test('[websocket-t80] publishing before start, or without a connection, is a developer error', async () => {
    await assert.rejects(pubsubRelay().publish({ type: 'all', data: 1 }), DeveloperError);
    await assert.rejects(
      pubsubRelay({ ...UNSIGNED, pubsub: 'missing' }).start(() => undefined),
      testMatch.error({ code: 'leyyo.pubsub.not-found' }),
    );
  });

  test('[websocket-t81] the connection may come through a DI token; something else is refused', async () => {
    const events = await open('by-token');
    const good = token<PubsubBase>('test.ws.pubsub.Events');
    const bad = token<PubsubBase>('test.ws.pubsub.NotAPubsub');
    container.provide(good, { useValue: events });
    container.provide(bad, { useValue: {} as PubsubBase });
    const relay = pubsubRelay({ ...UNSIGNED, pubsub: good, channel: 'orders.ws-message-sent' });
    await relay.start(() => undefined);
    await relay.publish({ type: 'all', data: 1 });
    testMatch.same([...events.native.keys()], ['orders.ws-message-sent']);
    await relay.stop();
    await assert.rejects(
      pubsubRelay({ ...UNSIGNED, pubsub: bad }).start(() => undefined),
      testMatch.error({ code: 'leyyo.websocket.pubsub.not-a-pubsub' }),
    );
  });

  test('[websocket-t82] with WS_RELAY_KEY messages are signed; an unsigned or foreign one is dropped and warned about', async () => {
    const KEY = 'w'.repeat(40);
    config.load({ sources: [testTool.source({ WS_RELAY_KEY: KEY }, 'env')] });
    const lines = logger.$testCapture();
    const pubsub = await open();
    const got: WsRelayMessage[] = [];
    const relay = pubsubRelay({ channel: 'shop.ws-message-sent' });
    await relay.start((m) => got.push(m));
    await relay.publish({ type: 'all', data: { n: 1 } });
    await pubsub.publish('shop.ws-message-sent', { data: { type: 'forged', data: {} } });
    const foreign = await hubSigning.sign(
      'shop.ws-message-sent',
      { type: 'foreign', data: {} },
      { current: 'f'.repeat(40) },
    );
    await pubsub.publish('shop.ws-message-sent', { data: foreign });
    await pubsub.drain();
    testMatch.same(got, [{ type: 'all', data: { n: 1 } }]);
    assert.equal(
      lines.filter((l) => l.message === 'a relay message without a valid signature is dropped')
        .length,
      1,
    );
    await relay.stop();
  });

  test('[websocket-t188] a signed message is taken once per process: a repeat is dropped, and two relays of a channel deliver it once', async () => {
    const KEY = 'w'.repeat(40);
    config.load({ sources: [testTool.source({ WS_RELAY_KEY: KEY }, 'env')] });
    const pubsub = await open();
    const got: WsRelayMessage[] = [];
    const relay = pubsubRelay({ channel: 'shop.ws-message-sent' });
    await relay.start((m) => got.push(m));
    // The same signed message twice, as a redelivery or a replay would bring it.
    const signed = await hubSigning.sign(
      'shop.ws-message-sent',
      { type: 'all', data: { n: 1 } },
      { current: KEY },
    );
    await pubsub.publish('shop.ws-message-sent', { data: signed });
    await pubsub.publish('shop.ws-message-sent', { data: signed });
    await pubsub.drain();
    testMatch.same(got, [{ type: 'all', data: { n: 1 } }]);
    // A second relay of the channel in the process: one of the two takes each message.
    const second: WsRelayMessage[] = [];
    const other = pubsubRelay({ channel: 'shop.ws-message-sent' });
    await other.start((m) => second.push(m));
    await relay.publish({ type: 'all', data: { n: 2 } });
    await pubsub.drain();
    assert.equal(got.length - 1 + second.length, 1);
    await relay.stop();
    await other.stop();
  });

  test('[websocket-t83] on a pub/sub that is not open the start fails with PubsubUnavailableError, not a developer error, so the server tries it again; once open it starts', async () => {
    const pubsub = PubsubMemory.create().configure({}).attach();
    const relay = pubsubRelay(UNSIGNED);
    const failed = await relay.start(() => undefined).catch((e: unknown) => e);
    assert.ok(failed instanceof PubsubUnavailableError);
    assert.ok(!(failed instanceof DeveloperError));
    await pubsub.connect();
    const got: WsRelayMessage[] = [];
    await relay.start((m) => got.push(m));
    await relay.publish({ type: 'all', data: 1 });
    await pubsub.drain();
    testMatch.same(got, [{ type: 'all', data: 1 }]);
    await relay.stop();
  });
});

describe('a relay without a key', () => {
  test('[websocket-t84] a relay without WS_RELAY_KEY allowed by WS_RELAY_IS_UNSIGNED_ALLOWED starts with a developer warning; with the key it starts without one', async () => {
    config.load({ sources: [testTool.source({ WS_RELAY_IS_UNSIGNED_ALLOWED: 'true' }, 'env')] });
    const lines = logger.$testCapture();
    await open();
    const unsigned = pubsubRelay({ channel: 'shop.ws-message-sent' });
    await unsigned.start(() => undefined);
    await unsigned.stop();
    const warned = (): number => lines.filter((l) => l.message === 'developer warning').length;
    assert.equal(warned(), 1);
    config.$testReset();
    developerWarnings.$testReset();
    config.load({ sources: [testTool.source({ WS_RELAY_KEY: 'w'.repeat(40) }, 'env')] });
    const signed = pubsubRelay({ channel: 'shop.ws-message-sent' });
    await signed.start(() => undefined);
    await signed.stop();
    assert.equal(warned(), 1);
  });

  test('[websocket-t85] without WS_RELAY_KEY and without the opt-in the start is refused with a developer error', async () => {
    const pubsub = await open();
    const refused = testMatch.error({ code: 'leyyo.websocket.pubsub.missing-relay-key' });
    // Before the config is loaded, and with a loaded config that has no key.
    await assert.rejects(
      pubsubRelay({ channel: 'shop.ws-message-sent' }).start(() => undefined),
      refused,
    );
    config.load({ sources: [testTool.source()] });
    const relay = pubsubRelay({ channel: 'shop.ws-message-sent' });
    const error = await relay.start(() => undefined).catch((e: unknown) => e);
    assert.ok(error instanceof DeveloperError);
    assert.match(String(error.params['fix']), /WS_RELAY_KEY/);
    assert.match(String(error.params['fix']), /WS_RELAY_IS_UNSIGNED_ALLOWED=true/);
    // Nothing was subscribed, and the relay publishes nothing.
    testMatch.same([...pubsub.native.keys()], []);
    await assert.rejects(relay.publish({ type: 'all', data: 1 }), DeveloperError);
  });

  test('[websocket-t86] the option isUnsignedAllowed opts in without the config and wins over WS_RELAY_IS_UNSIGNED_ALLOWED', async () => {
    const pubsub = await open();
    const got: WsRelayMessage[] = [];
    const relay = pubsubRelay({ channel: 'shop.ws-message-sent', isUnsignedAllowed: true });
    await relay.start((m) => got.push(m));
    await pubsub.publish('shop.ws-message-sent', { data: { type: 'all', data: { n: 1 } } });
    await pubsub.drain();
    testMatch.same(got, [{ type: 'all', data: { n: 1 } }]);
    await relay.stop();
    config.load({ sources: [testTool.source({ WS_RELAY_IS_UNSIGNED_ALLOWED: 'true' }, 'env')] });
    await assert.rejects(
      pubsubRelay({ channel: 'shop.ws-message-sent', isUnsignedAllowed: false }).start(
        () => undefined,
      ),
      testMatch.error({ code: 'leyyo.websocket.pubsub.missing-relay-key' }),
    );
  });
});
