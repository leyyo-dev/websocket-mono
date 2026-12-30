import { afterEach, describe, test } from 'vitest';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  NoInput,
  provider,
  revocationSignal,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { caller } from '@leyyo/caller';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnAuthenticate,
  OnConnect,
  OnMessage,
  WsController,
  wsServer,
  type WsSession,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** Holds a handler after it verified its credentials, until the test lets it go. */
let gate: Promise<void> | undefined;

/** Verifies `authorization: <sid> <jti>` as `@Authenticate` does: the caller and the claims. */
function verify(ctx: HandlerContext): void {
  const { authorization } = ctx.get(CALL_REQUEST).headers;
  if (typeof authorization === 'string') {
    const [sid = '', jti = ''] = authorization.split(' ');
    caller.set('userId', 'defne');
    caller.set('sessionId', sid);
    ctx.setLocal(AUTH_CLAIMS, { sid, jti });
  }
}

@WsController()
class OrderSocket {
  @OnConnect()
  @NoInput()
  async open(_input: undefined, ctx: HandlerContext): Promise<void> {
    verify(ctx);
    await gate;
  }

  @OnAuthenticate()
  @NoInput()
  renew(_input: undefined, ctx: HandlerContext): void {
    verify(ctx);
  }

  @OnMessage('orders.read')
  @NoInput()
  async read(_input: undefined, ctx: HandlerContext): Promise<void> {
    verify(ctx);
    await gate;
  }
}

interface Client {
  readonly closes: string[];
  readonly sent: string[];
  readonly session: WsSession;
}

async function connect(authorization?: string): Promise<Client> {
  const closes: string[] = [];
  const sent: string[] = [];
  const session = wsServer.open(
    {
      send: (type) => {
        sent.push(type);
      },
      close: (code, reason) => {
        closes.push(`${String(code)} ${String(reason)}`);
      },
    },
    { path: '/ws', query: {}, headers: authorization === undefined ? {} : { authorization } },
  );
  await testTool.flush();
  return { closes, sent, session };
}

function mount(): void {
  MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
  FakeWsProvider.create().ws({ isAuthRequired: false }).attach();
  wsServer.mount({ controllers: [OrderSocket] });
}

/** Holds the handlers from now on; the answer lets them go. */
function hold(): () => Promise<void> {
  let open!: () => void;
  gate = new Promise((resolve) => {
    open = resolve;
  });
  return async () => {
    open();
    gate = undefined;
    await testTool.flush();
  };
}

const REVOKED = ['1008 credentials revoked'];

afterEach(async () => {
  gate = undefined;
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('revoked credentials', () => {
  test('[websocket-t273] a revoked session closes its connections and gets no push; other sessions of the user stay', async () => {
    mount();
    const [tab, otherTab, phone, guest] = [
      await connect('s1 t1'),
      await connect('s1 t2'),
      await connect('s2 t3'),
      await connect(),
    ];
    revocationSignal.report({ kind: 'session', id: 's1' });
    await wsServer.broadcast('orders.changed', {});
    testMatch.same([tab.closes, otherTab.closes], [REVOKED, REVOKED]);
    testMatch.same([phone.closes, guest.closes], [[], []]);
    testMatch.same([tab.sent, phone.sent], [[], ['orders.changed']]);
    // The id of a session is none of a token.
    revocationSignal.report({ kind: 'token', id: 's2' });
    testMatch.same(phone.closes, []);
  });

  test('[websocket-t274] one that verified its credentials a moment before is closed as it opens', async () => {
    mount();
    const release = hold();
    const late = await connect('s1 t1');
    revocationSignal.report({ kind: 'session', id: 's1' });
    testMatch.same(late.closes, []);
    await release();
    testMatch.same(late.closes, REVOKED);
  });

  test('[websocket-t275] a revoked token closes its own connections; one renewed with an auth message left it', async () => {
    mount();
    const [old, renewed] = [await connect('s1 t1'), await connect('s1 t1')];
    renewed.session.receive({ type: 'auth', data: { authorization: 's1 t2' } });
    await testTool.flush();
    revocationSignal.report({ kind: 'token', id: 't1' });
    testMatch.same([old.closes, renewed.closes], [REVOKED, []]);
    revocationSignal.report({ kind: 'token', id: 't2' });
    testMatch.same(renewed.closes, REVOKED);
  });

  test('[websocket-t276] a message that ran past a new auth does not bring the old token back', async () => {
    mount();
    const client = await connect('s1 t1');
    const release = hold();
    client.session.receive({ type: 'orders.read', data: undefined });
    await testTool.flush();
    client.session.receive({ type: 'auth', data: { authorization: 's1 t2' } });
    await testTool.flush();
    await release();
    revocationSignal.report({ kind: 'token', id: 't1' });
    testMatch.same(client.closes, []);
    revocationSignal.report({ kind: 'token', id: 't2' });
    testMatch.same(client.closes, REVOKED);
  });

  test('[websocket-t277] credentials only a message verified count too', async () => {
    mount();
    const client = await connect();
    revocationSignal.report({ kind: 'token', id: 't1' });
    client.session.receive({ type: 'auth', data: { authorization: 's1 t1' } });
    await testTool.flush();
    testMatch.same(client.closes, []);
    revocationSignal.report({ kind: 'session', id: 's1' });
    testMatch.same(client.closes, REVOKED);
  });
});
