import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  CALL_REQUEST,
  NoInput,
  provider,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { caller, userSignOut } from '@leyyo/caller';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnConnect,
  OnMessage,
  WsController,
  WsRelayUnavailableError,
  wsServer,
  type WsRelay,
  type WsRelayMessage,
  type WsSession,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** Holds a connect handler after it verified its user, until the test lets it go. */
let gate: Promise<void> | undefined;

@WsController()
class UserSocket {
  @OnConnect()
  @NoInput()
  async open(_input: undefined, ctx: HandlerContext): Promise<void> {
    const user = ctx.get(CALL_REQUEST).headers['user'];
    if (user === 'nobody') {
      throw new UnauthorizedError();
    }
    await gate;
    if (typeof user === 'string') {
      caller.set('userId', user);
    }
  }

  @OnMessage('users.become')
  become(): void {
    caller.set('userId', 'defne');
  }
}

/** The relay of a pod: what one publishes, every pod hears. */
class SharedRelay implements WsRelay {
  readonly published: WsRelayMessage[] = [];
  deliver: ((message: WsRelayMessage) => void) | undefined;

  constructor(private readonly _isDown = false) {}

  start(deliver: (message: WsRelayMessage) => void): Promise<void> {
    if (this._isDown) {
      return Promise.reject(new UnauthorizedError());
    }
    this.deliver = deliver;
    return Promise.resolve();
  }

  publish(message: WsRelayMessage): Promise<void> {
    this.published.push(message);
    return Promise.resolve();
  }

  stop(): Promise<void> {
    return Promise.resolve();
  }
}

interface Client {
  readonly closes: (string | undefined)[];
  readonly sent: string[];
  readonly session: WsSession;
}

async function connect(user?: string): Promise<Client> {
  const closes: (string | undefined)[] = [];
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
    { path: '/ws', query: {}, headers: user === undefined ? {} : { user } },
  );
  await testTool.flush();
  return { closes, sent, session };
}

async function mount(relay?: WsRelay): Promise<void> {
  MemoryHttpProvider.create().http({ contextPath: 'app' }).attach();
  FakeWsProvider.create()
    .ws(relay === undefined ? {} : { relay })
    .attach();
  wsServer.mount({ controllers: [UserSocket] });
  await wsServer.connectRelay();
}

afterEach(async () => {
  gate = undefined;
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('disconnectUser', () => {
  test('[websocket-t267] a sign-out everywhere closes every connection of the user and no other', async () => {
    await mount();
    const [phone, laptop, other, guest] = [
      await connect('defne'),
      await connect('defne'),
      await connect('lars'),
      await connect(),
    ];
    testMatch.same(await userSignOut.everywhere('defne'), { 'websocket-connections': 2 });
    testMatch.same([phone.closes, laptop.closes], [['1008 signed out'], ['1008 signed out']]);
    testMatch.same([other.closes, guest.closes], [[], []]);
    // The user of a message with a check of its own counts too.
    guest.session.receive({ type: 'users.become', data: undefined });
    await testTool.flush();
    assert.equal(await wsServer.disconnectUser('defne'), 1);
    testMatch.same(guest.closes, ['1008 signed out']);
  });

  test('[websocket-t268] a connection that verified its user a moment before the sign-out is closed as it opens', async () => {
    await mount();
    let open!: () => void;
    gate = new Promise((resolve) => {
      open = resolve;
    });
    const late = await connect('defne');
    assert.equal(await wsServer.disconnectUser('defne'), 0);
    open();
    await testTool.flush();
    testMatch.same(late.closes, ['1008 signed out']);
    gate = undefined;
    // Signed in again: a new connection stays.
    testMatch.same((await connect('defne')).closes, []);
  });

  test('[websocket-t269] through the relay every pod closes its own; the message never reaches a browser, one of another shape is dropped', async () => {
    const relay = new SharedRelay();
    await mount(relay);
    const mine = await connect('lars');
    await wsServer.disconnectUser('defne');
    testMatch.same(relay.published, [{ type: 'leyyo:disconnect-user', data: 'defne' }]);
    relay.deliver?.({ type: 'leyyo:disconnect-user', data: { user: 'lars' } });
    relay.deliver?.({ type: 'leyyo:disconnect-user', data: '' });
    testMatch.same(mine.closes, []);
    relay.deliver?.({ type: 'leyyo:disconnect-user', data: 'lars' });
    testMatch.same(mine.closes, ['1008 signed out']);
    testMatch.same(mine.sent, []);
  });

  test('[websocket-t270] with a relay that has not started, this pod closes its own and the call fails', async () => {
    await mount(new SharedRelay(true));
    const mine = await connect('defne');
    const error = await testTool.rejectionOf(wsServer.disconnectUser('defne'));
    assert.ok(error instanceof WsRelayUnavailableError);
    testMatch.same(mine.closes, ['1008 signed out']);
  });
});
