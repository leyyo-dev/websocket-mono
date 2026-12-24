import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  CALL_REQUEST,
  logger,
  NoInput,
  Output,
  provider,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnAuthenticate,
  OnMessage,
  WsController,
  wsServer,
  type WsAnswer,
  type WsOptions,
  type WsPlug,
  type WsPlugMessage,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** The `auth` messages whose handler waits: each entry lets one go on. */
const gates: (() => void)[] = [];
/** The handlers that ran, in the order they started. */
const ran: string[] = [];

/** `Bearer good` passes once its gate opens; any other token is refused then. */
@WsController()
class GatedSocket {
  @OnAuthenticate()
  @NoInput()
  async authenticated(_input: undefined, ctx: HandlerContext): Promise<void> {
    const token = ctx.get(CALL_REQUEST).headers['authorization'];
    await new Promise<void>((resolve) => {
      gates.push(resolve);
    });
    if (token !== 'Bearer good') {
      throw new UnauthorizedError();
    }
  }

  @OnMessage('orders.one')
  @Output('string')
  one(): string {
    ran.push('one');
    return 'one';
  }

  @OnMessage('orders.two')
  @Output('string')
  two(): string {
    ran.push('two');
    return 'two';
  }

  @OnMessage('orders.late')
  @Output('string')
  late(): string {
    ran.push('late');
    return 'late';
  }

  @OnMessage('credentials.read')
  @NoInput()
  @Output('string')
  read(_input: undefined, ctx: HandlerContext): string {
    return ctx.get(CALL_REQUEST).headers['authorization'] ?? 'none';
  }
}

/** A plug that records whether the connection of its message had authenticated. */
class SeeingPlug implements WsPlug {
  readonly name = 'seeing';
  readonly types = ['plug.do'];
  readonly expiryGraceMs = 0;
  readonly received: boolean[] = [];

  mount(): void {
    return undefined;
  }

  receive(message: WsPlugMessage): Promise<void> {
    this.received.push(message.connection.isAuthenticated);
    message.answer({ data: message.connection.isAuthenticated });
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

interface Opened {
  readonly session: ReturnType<typeof wsServer.open>;
  /** What the client saw, in order: `<id>=<data or error name>`, `send:<type>`, `close:<reason>`. */
  readonly events: string[];
}

/** Opens a connection whose socket records what it sends and reports its close at once. */
function open(): Opened {
  const events: string[] = [];
  const session = wsServer.open(
    {
      send: (type, data) => {
        events.push(`send:${type}:${String((data as { name?: string } | null)?.name)}`);
      },
      close: (_code = 1000, reason = '') => {
        events.push(`close:${reason}`);
        session.closed(_code, reason);
      },
    },
    { path: '/ws', query: {}, headers: {} },
  );
  return { session, events };
}

/** Sends a message that asks for an answer; the answer is recorded under `id` as it comes. */
function send(opened: Opened, id: string, type: string, data?: unknown): Promise<WsAnswer> {
  return new Promise((resolve) => {
    opened.session.receive({
      type,
      data,
      answer: (answer) => {
        opened.events.push(
          `${id}=${'error' in answer ? answer.error.name : JSON.stringify(answer.data)}`,
        );
        resolve(answer);
      },
    });
  });
}

/** Lets the work that is ready run: the turns of the event loop a message needs, no clock. */
async function settle(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

/** Lets the oldest waiting `auth` handler go on. */
function openGate(): void {
  const gate = gates.shift();
  assert.ok(gate !== undefined, 'no auth handler waits');
  gate();
}

function start(ws: WsOptions = {}): void {
  MemoryHttpProvider.create().attach();
  FakeWsProvider.create().ws(ws).attach();
  wsServer.mount({ controllers: [GatedSocket] });
}

const UNAUTHENTICATED = 'leyyo.websocket.UnauthenticatedConnectionError';
const FULL = 'leyyo.websocket.AuthWaitFullError';

describe('messages behind a pending auth', () => {
  afterEach(async () => {
    vi.useRealTimers();
    for (const gate of gates.splice(0)) {
      gate();
    }
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    ran.length = 0;
  });

  test('[websocket-t234] messages sent behind an auth wait for it and run in arrival order once it passed, after its answer and before a later message; without a pending auth a message is refused at once', async () => {
    start({ isAuthRequired: true });
    const client = open();
    // No auth was sent yet: nothing waits.
    testMatch.like(await send(client, 'early', 'orders.one'), {
      error: { name: UNAUTHENTICATED, status: 401 },
    });
    void send(client, 'a', 'auth', { authorization: 'Bearer good' });
    void send(client, 'one', 'orders.one');
    void send(client, 'two', 'orders.two');
    await settle();
    // The auth is still being verified: the two wait; a ping is answered meanwhile.
    assert.equal(gates.length, 1);
    testMatch.same(await send(client, 'p', 'ping', 1), { data: 1 });
    testMatch.same(ran, []);
    testMatch.same(client.events, [`early=${UNAUTHENTICATED}`, 'p=1']);
    openGate();
    // Sent while the auth settles: behind the ones that wait.
    const late = send(client, 'late', 'orders.late');
    testMatch.same(await late, { data: 'late' });
    testMatch.same(ran, ['one', 'two', 'late']);
    testMatch.same(client.events.slice(2), ['a=true', 'one="one"', 'two="two"', 'late="late"']);
    // Authenticated: nothing waits any more, also while new credentials are verified.
    void send(client, 'again', 'auth', { authorization: 'Bearer good' });
    testMatch.same(await send(client, 'direct', 'orders.one'), { data: 'one' });
    assert.equal(gates.length, 1);
    client.session.closed(1000, '');
  });

  test('[websocket-t235] when the auth is rejected or the deadline passes, each waiting message gets its 401 before the close; after a credentials message of a wrong shape they are refused and the connection stays', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    start({ isAuthRequired: true, authTimeoutMs: 1_000 });
    const rejected = open();
    void send(rejected, 'a', 'auth', { authorization: 'Bearer bad' });
    void send(rejected, 'one', 'orders.one');
    // One that asks for no answer gets an `error` message, as it does today.
    rejected.session.receive({ type: 'orders.two', data: null });
    await settle();
    testMatch.same(rejected.events, []);
    openGate();
    await settle();
    testMatch.same(rejected.events, [
      'a=leyyo.core.UnauthorizedError',
      `one=${UNAUTHENTICATED}`,
      `send:error:${UNAUTHENTICATED}`,
      'close:authentication rejected',
    ]);

    const timedOut = open();
    void send(timedOut, 'a', 'auth', { authorization: 'Bearer good' });
    void send(timedOut, 'one', 'orders.one');
    await settle();
    testMatch.same(timedOut.events, []);
    vi.advanceTimersByTime(1_000);
    testMatch.same(timedOut.events, [`one=${UNAUTHENTICATED}`, 'close:authentication timeout']);

    const malformed = open();
    void send(malformed, 'a', 'auth', { cookie: 'not allowed' });
    const behind = send(malformed, 'one', 'orders.one');
    testMatch.like(await behind, { error: { name: UNAUTHENTICATED, status: 401 } });
    testMatch.same(malformed.events, [
      'a=leyyo.websocket.InvalidCredentialsMessageError',
      `one=${UNAUTHENTICATED}`,
    ]);
    testMatch.same(ran, []);
    malformed.session.closed(1000, '');
  });

  test('[websocket-t236] at most maxAuthWaitMessages messages and maxAuthWaitBytes bytes of one connection wait; one more is refused at once with AuthWaitFullError (429) and the others still run', async () => {
    for (const ws of [
      { maxAuthWaitMessages: -1 },
      { maxAuthWaitMessages: 1.5 },
      { maxAuthWaitBytes: -1 },
    ]) {
      assert.throws(
        () => FakeWsProvider.create('bad').ws(ws).attach(),
        testMatch.error({ code: 'leyyo.websocket.invalid-auth-wait' }),
      );
    }
    testMatch.like(FakeWsProvider.create('plain').attach(), {
      maxAuthWaitMessages: 16,
      maxAuthWaitBytes: 1_048_576,
    });
    provider.$testClear('ws');
    // The bytes follow the largest message the server takes.
    testMatch.like(FakeWsProvider.create('small').ws({ maxPayloadBytes: 4_096 }).attach(), {
      maxAuthWaitBytes: 4_096,
    });
    provider.$testClear('ws');
    start({ isAuthRequired: true, maxAuthWaitMessages: 2, maxAuthWaitBytes: 10 });
    const client = open();
    void send(client, 'a', 'auth', { authorization: 'Bearer good' });
    // A text counts by its length: 6 bytes wait, 5 more would pass the 10.
    void send(client, 'one', 'orders.one', '123456');
    testMatch.like(await send(client, 'big', 'orders.two', '12345'), {
      error: { name: FULL, status: 429, params: { bound: 'bytes' } },
    });
    void send(client, 'two', 'orders.two');
    testMatch.like(await send(client, 'third', 'orders.late'), {
      error: { name: FULL, status: 429, params: { bound: 'messages' } },
    });
    // Another connection has its own room.
    const other = open();
    void send(other, 'a', 'auth', { authorization: 'Bearer good' });
    const waiting = send(other, 'one', 'orders.one');
    await settle();
    testMatch.same(ran, []);
    openGate();
    openGate();
    await waiting;
    await settle();
    testMatch.same(client.events, [
      `big=${FULL}`,
      `third=${FULL}`,
      'a=true',
      'one="one"',
      'two="two"',
    ]);
    testMatch.same(other.events, ['a=true', 'one="one"']);
    client.session.closed(1000, '');
    other.session.closed(1000, '');
  });

  test('[websocket-t237] a connection that closes while messages wait keeps none of them: they end without a handler and without an answer', async () => {
    start({ isAuthRequired: true });
    const client = open();
    void send(client, 'a', 'auth', { authorization: 'Bearer good' });
    void send(client, 'one', 'orders.one');
    void send(client, 'two', 'orders.two');
    await settle();
    client.session.closed(1006, '');
    await settle();
    // The auth handler still runs; the two waiting messages are no running work any more.
    const lines = logger.$testCapture();
    await wsServer.close(0);
    const running = lines
      .filter((l) => l.message === 'websocket handlers still running at close')
      .map((l) => l.fields?.['running']);
    assert.ok(running.length > 0);
    testMatch.same([...new Set(running)], [1]);
    openGate();
    await settle();
    testMatch.same(ran, []);
    // Only the auth itself still answers, to a connection that is gone.
    testMatch.same(client.events, ['a=false']);
  });

  test('[websocket-t238] a plug’s message and, without isAuthRequired, a handler’s message wait for a pending auth too and run with its credentials; of two auths running at once the first that passes ends the wait', async () => {
    const plug = new SeeingPlug();
    start({ plugs: [plug], isAuthRequired: false });
    const client = open();
    // Not required and no auth pending: served as ever, without credentials.
    testMatch.same(await send(client, 'r0', 'credentials.read'), { data: 'none' });
    void send(client, 'a1', 'auth', { authorization: 'Bearer good' });
    void send(client, 'a2', 'auth', { cookie: 'not allowed' });
    void send(client, 'p', 'plug.do');
    const read = send(client, 'r1', 'credentials.read');
    await settle();
    // The second auth ran and failed on its own; the first still runs, so the wait goes on.
    testMatch.same(client.events, [
      'r0="none"',
      'a2=leyyo.websocket.InvalidCredentialsMessageError',
    ]);
    testMatch.same(plug.received, []);
    openGate();
    testMatch.same(await read, { data: 'Bearer good' });
    testMatch.same(plug.received, [true]);
    testMatch.same(client.events.slice(2), ['a1=true', 'p=true', 'r1="Bearer good"']);
    client.session.closed(1000, '');
  });
});
