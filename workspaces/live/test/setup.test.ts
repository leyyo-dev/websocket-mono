import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { config } from '@leyyo/core';
import type { WsPlugHost } from '@leyyo/websocket';
import { wsLive } from '@leyyo/websocket-live';
import { LiveBuffer } from '../src/live-buffer.ts';

/** A host of a server, as the WebSocket server gives it to its plugs. */
function hostOf(hasAuthenticate = true): WsPlugHost {
  return { label: 'ws:main', hasAuthenticate, authCloseCode: 1008, deliver: () => undefined };
}

const permission = { action: 'list', resource: 'app.User' };

describe('setup', () => {
  afterEach(() => {
    config.$testReset();
  });

  test('[websocket-t124] wsLive turns a direction on, with valid topics; it takes the types of its directions', () => {
    const fails = (code: string, make: () => unknown): void => {
      assert.throws(make, testMatch.error({ code }));
    };
    fails('leyyo.websocket.live.nothing-on', () => wsLive({}));
    fails('leyyo.websocket.live.no-topics', () => wsLive({ events: { topics: {} } }));
    fails('leyyo.websocket.live.invalid-topic', () =>
      wsLive({ events: { topics: { users: { permission } } } }),
    );
    fails('leyyo.websocket.live.invalid-topic', () =>
      wsLive({
        events: {
          topics: { 'user.record-updated': { permission, isolation: ['the tenant'] } },
          isolationOf: () => ({}),
        },
      }),
    );
    fails('leyyo.websocket.live.invalid-permission', () =>
      wsLive({ events: { topics: { 'user.record-updated': { permission: { action: ' ' } } } } }),
    );
    fails('leyyo.websocket.live.no-isolation-reader', () =>
      wsLive({
        events: { topics: { 'user.record-updated': { permission, isolation: ['tenant'] } } },
      }),
    );
    const calls = wsLive({ calls: true });
    testMatch.like(calls, { name: 'live', types: ['http'], hasCalls: true, topics: [] });
    assert.equal(calls.expiryGraceMs, 5_000);
    const events = wsLive({ events: { topics: { 'user.record-updated': { permission } } } });
    testMatch.like(events, {
      types: ['subscribe', 'unsubscribe'],
      hasCalls: false,
      topics: ['user.record-updated'],
    });
    assert.equal(events.expiryGraceMs, 0);
  });

  test('[websocket-t161] a blank resource of a topic permission is invalid; one left out is not', () => {
    for (const resource of ['', '  ']) {
      assert.throws(
        () =>
          wsLive({
            events: {
              topics: { 'user.record-updated': { permission: { action: 'list', resource } } },
            },
          }),
        testMatch.error({
          code: 'leyyo.websocket.live.invalid-permission',
          params: { topic: 'user.record-updated', resource },
        }),
      );
    }
    const serviceAction = wsLive({
      events: { topics: { 'user.record-updated': { permission: { action: 'list' } } } },
    });
    testMatch.like(serviceAction, { topics: ['user.record-updated'] });
  });

  test('[websocket-t151] the catalog names the messages with their schemas, and the topics with their permission and isolation', () => {
    const both = wsLive({
      calls: true,
      events: {
        topics: {
          'user.record-updated': {
            permission: { action: 'list', resource: 'app.User' },
            isolation: ['tenant'],
          },
        },
        isolationOf: () => ({ tenant: 't1' }),
      },
    });
    testMatch.same(
      both.catalog.takes.map((m) => [m.type, m.reply !== undefined]),
      [
        ['http', true],
        ['subscribe', true],
        ['unsubscribe', true],
      ],
    );
    testMatch.like(both.catalog.takes[1]?.payload, {
      properties: { topics: { items: { enum: ['user.record-updated'] } } },
    });
    testMatch.same(
      both.catalog.sends.map((m) => [m.type, m.isTopic === true]),
      [
        ['user.record-updated', true],
        ['resync', false],
      ],
    );
    testMatch.same(both.catalog.sends[0]?.details, {
      permission: { action: 'list', resource: 'app.User' },
      isolation: ['tenant'],
    });
    testMatch.like(both.catalog.sends[0]?.payload, { required: ['id', 'revision'] });
    // Calls only: the http message, nothing sent.
    const calls = wsLive({ calls: true });
    testMatch.same(
      calls.catalog.takes.map((m) => m.type),
      ['http'],
    );
    assert.equal(calls.catalog.sends.length, 0);
  });

  test('[websocket-t125] the mount needs @OnAuthenticate, allowable call headers and a plug per server', async () => {
    assert.throws(
      () => {
        wsLive({ calls: true }).mount(hostOf(false));
      },
      testMatch.error({ code: 'leyyo.websocket.live.no-authenticate' }),
    );
    config.load({
      sources: [testTool.source({ WS_LIVE_CALL_HEADERS: 'accept;authorization' }, 'env')],
    });
    assert.throws(
      () => {
        wsLive({ calls: true }).mount(hostOf());
      },
      testMatch.error({ code: 'leyyo.websocket.live.header-not-allowable' }),
    );
    config.$testReset();
    const plug = wsLive({ calls: true });
    plug.mount(hostOf());
    assert.throws(
      () => {
        plug.mount(hostOf());
      },
      testMatch.error({ code: 'leyyo.websocket.live.mounted' }),
    );
    await plug.close();
    plug.mount(hostOf());
    await plug.close();
  });

  test('[websocket-t126] the buffer keeps a room’s last events by count and age, once each; a lost position is undefined', () => {
    let now = 1_000;
    const buffer = new LiveBuffer({ size: 3, maxAgeMs: 100 }, () => now);
    const data = (revision: number) => ({ id: 'a', revision });
    for (const revision of [1, 2, 3, 4]) {
      assert.equal(buffer.add('room', `${String(revision)}@a`, data(revision)), true);
      now += 10;
    }
    // Heard twice: kept once and not sent again.
    assert.equal(buffer.add('room', '4@a', data(4)), false);
    // The count pushed the first one out.
    assert.equal(buffer.after('room', '1@a'), undefined);
    testMatch.same(
      buffer.after('room', '2@a')?.map((e) => e.position),
      ['3@a', '4@a'],
    );
    testMatch.same(buffer.after('room', '4@a'), []);
    assert.equal(buffer.after('other', '4@a'), undefined);
    // The age: at 1 125 the events of 1 025 and before are gone.
    now = 1_125;
    testMatch.same(
      buffer.after('room', '4@a')?.map((e) => e.position),
      [],
    );
    assert.equal(buffer.after('room', '3@a'), undefined);
    now = 1_200;
    buffer.prune();
    assert.equal(buffer.rooms, 0);
    const none = new LiveBuffer({ size: 3, maxAgeMs: 0 }, () => now);
    assert.equal(none.add('room', '1@a', data(1)), true);
    assert.equal(none.after('room', '1@a'), undefined);
  });
});
