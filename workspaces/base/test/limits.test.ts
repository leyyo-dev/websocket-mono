import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { type HandlerContext, NoInput, provider } from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnMessage,
  WS_CONNECTION,
  WsController,
  wsServer,
  type WsHandshake,
  type WsOptions,
  type WsSession,
} from '@leyyo/websocket';

import { FakeWsProvider } from './fake.ts';

const handled: string[] = [];

@WsController()
class LimitSocket {
  @OnMessage('limit.note')
  note(): void {
    handled.push('note');
  }

  @OnMessage('limit.leave')
  @NoInput()
  leave(_input: undefined, ctx: HandlerContext): void {
    handled.push('leave');
    ctx.get(WS_CONNECTION).close(4000, 'left');
  }
}

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  handled.length = 0;
});

function mount(options: WsOptions): void {
  MemoryHttpProvider.create().attach();
  FakeWsProvider.create().ws(options).attach();
  wsServer.mount({ controllers: [LimitSocket] });
}

const from = (peer: string): WsHandshake => ({ path: '/ws', query: {}, headers: {}, peer });

/** Opens a connection whose socket only records its closes: the client never answers them. */
function open(peer = '10.0.0.1'): { session: WsSession; closes: (number | undefined)[] } {
  const closes: (number | undefined)[] = [];
  const session = wsServer.open(
    {
      send: () => undefined,
      close: (code) => {
        closes.push(code);
      },
    },
    from(peer),
  );
  return { session, closes };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('the limits of the open connections', () => {
  test('[websocket-t246] an upgrade beyond maxConnections is refused with 503, until a connection closes', async () => {
    mount({ maxConnections: 2 });
    const first = open();
    assert.equal(await wsServer.authorize(from('10.0.0.2')), undefined);
    open('10.0.0.2');
    testMatch.like(await wsServer.authorize(from('10.0.0.3')), {
      status: 503,
      // A 503 is hidden behind the name of the core.
      body: { name: 'leyyo.core.ServiceUnavailableError' },
    });
    first.session.closed(1000, '');
    assert.equal(await wsServer.authorize(from('10.0.0.3')), undefined);
    // Two authorized at once: the one opened last is closed.
    testMatch.same(open('10.0.0.3').closes, []);
    testMatch.same(open('10.0.0.4').closes, [1013]);
  });

  test('[websocket-t247] an upgrade beyond maxConnectionsPerPeer is refused with 429, of its address only', async () => {
    mount({ maxConnectionsPerPeer: 1 });
    const first = open('10.0.0.1');
    testMatch.like(await wsServer.authorize(from('10.0.0.1')), {
      status: 429,
      body: { name: 'leyyo.websocket.PeerConnectionsFullError' },
    });
    assert.equal(await wsServer.authorize(from('10.0.0.2')), undefined);
    first.session.closed(1000, '');
    assert.equal(await wsServer.authorize(from('10.0.0.1')), undefined);
  });

  test('[websocket-t248] a limit that is not a whole number of 1 or more is a developer error', () => {
    for (const options of [{ maxConnections: 0 }, { maxConnectionsPerPeer: 1.5 }]) {
      assert.throws(
        () => FakeWsProvider.create().ws(options).attach(),
        testMatch.error({ code: 'leyyo.websocket.invalid-connection-limit' }),
      );
    }
  });
});

describe('a connection this side closed', () => {
  test('[websocket-t249] takes no message any more, though its socket still delivers them', async () => {
    mount({ messageRate: { limit: 3, windowMs: 40 } });
    const left = open();
    left.session.receive({ type: 'limit.leave', data: undefined });
    await testTool.until(() => left.closes.length === 1);
    left.session.receive({ type: 'limit.note', data: undefined });
    await tick();
    testMatch.same(handled, ['leave']);

    // Closed by the rate limit: not even the messages of the next window.
    handled.length = 0;
    const fast = open();
    for (let index = 0; index < 4; index++) {
      fast.session.receive({ type: 'limit.note', data: undefined });
    }
    await testTool.until(() => fast.closes.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const before = handled.length;
    fast.session.receive({ type: 'limit.note', data: undefined });
    await tick();
    assert.equal(handled.length, before);
    testMatch.same(fast.closes, [1008]);
  });
});
