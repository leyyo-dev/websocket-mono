import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  type AnyClass,
  catalog,
  defineUnit,
  developerWarnings,
  Lazy,
  lazyRecords,
  Fqn,
  HIDDEN_ERROR_NAME,
  Input,
  lazyEntry,
  logger,
  type LogRecord,
  Output,
  provider,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  OnAuthenticate,
  OnConnect,
  OnMessage,
  WsController,
  wsServer,
  type WsAnswer,
  type WsSession,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  catalog.$testReset();
  developerWarnings.$testReset();
  logger.$testReset();
});

/** How a lazy unit's entry defines its class when it is imported. */
type Define = (fqn: string, type: string) => void;

/** The controller class of a lazy controller, as its module defines it. */
const socketClass = (fqn: string, type: string): AnyClass => {
  @Fqn(fqn)
  @WsController()
  class ReportSocket {
    @OnMessage(type)
    @Input('string')
    @Output('string')
    build(data: string): string {
      return `built ${data}`;
    }
  }
  return ReportSocket;
};

/** Defines the controller class of a lazy controller, as its module would when imported. */
const defineSocket: Define = (fqn, type) => {
  socketClass(fqn, type);
};

interface LazyUnit {
  readonly fqn: string;
  readonly type: string;
  /** How many times the unit's entry was imported. */
  imports: number;
  /** Whether its module defined the class (it evaluates once, like a module). */
  isDefined: boolean;
  /** Whether the next import fails, as a module with an error at its top level. */
  shouldFail: boolean;
}

let sequence = 0;

/**
 * Defines a unit whose entry defines the controller when it is imported, counting the imports.
 * Every call gives a new FQN and type: the catalog and the registry are global.
 */
const lazyUnit = (define: Define = defineSocket): LazyUnit => {
  sequence++;
  const fqn = `test.lazy.Report${String(sequence)}Socket`;
  const type = `reports.report${String(sequence)}-build`;
  const unit: LazyUnit = { fqn, type, imports: 0, isDefined: false, shouldFail: false };
  defineUnit(`test.lazy.Report${String(sequence)}Unit`, {
    entries: {
      [fqn]: async () => {
        unit.imports++;
        // A real import resolves later; the messages that come meanwhile share it.
        await testTool.settle(5);
        if (unit.shouldFail) {
          unit.shouldFail = false;
          throw new TypeError('the module failed at its top level');
        }
        if (!unit.isDefined) {
          define(fqn, type);
          unit.isDefined = true;
        }
      },
    },
  });
  return unit;
};

/** Attaches the servers; the fake provider opens no socket. */
const attach = (): void => {
  MemoryHttpProvider.create().attach();
  FakeWsProvider.create().attach();
};

/** Whether a logged line carries an error with `text` in it (its key, its message). */
const hasError = (line: LogRecord, text: string): boolean =>
  line.error !== undefined && JSON.stringify(line.error).includes(text);

/** Opens a connection, counting its closes. */
const connect = (): { session: WsSession; closes: number[] } => {
  const closes: number[] = [];
  const session = wsServer.open(
    {
      send: () => undefined,
      close: (code) => {
        closes.push(code ?? 1000);
      },
    },
    { path: '/ws', query: {}, headers: {} },
  );
  return { session, closes };
};

/** Sends a message and waits for its answer. */
const ask = (session: WsSession, type: string, data: unknown): Promise<WsAnswer> =>
  new Promise<WsAnswer>((resolve) => {
    session.receive({ type, data, answer: resolve });
  });

describe('a lazy controller', () => {
  test('[websocket-t174] its types are routed from the start without importing its class, which loads once on the first message', async () => {
    const lines = logger.$testCapture();
    const unit = lazyUnit();
    const byEntry = lazyUnit();
    wsServer.lazy(unit.fqn, { types: [unit.type] });
    wsServer.lazy(lazyEntry<object>(byEntry.fqn), { types: [byEntry.type] });
    // A class imported before the start (by other code) stays lazy: not compiled at mount.
    byEntry.isDefined = true;
    const early = socketClass(byEntry.fqn, byEntry.type);
    attach();
    wsServer.mount({ controllers: [early] });
    assert.ok(wsServer.types.includes(unit.type));
    assert.ok(wsServer.types.includes(byEntry.type));
    testMatch.same([unit.imports, byEntry.imports], [0, 0]);
    const { session, closes } = connect();
    // A connection alone loads nothing.
    await testTool.settle(10);
    assert.equal(unit.imports, 0);
    // The messages that come during the load share it.
    const answers = await Promise.all([
      ask(session, unit.type, 'a'),
      ask(session, unit.type, 'b'),
      ask(session, byEntry.type, 'c'),
    ]);
    testMatch.same(answers, [{ data: 'built a' }, { data: 'built b' }, { data: 'built c' }]);
    testMatch.same(await ask(session, unit.type, 'd'), { data: 'built d' });
    testMatch.same([unit.imports, byEntry.imports], [1, 1]);
    assert.ok(lines.some((l) => l.message === 'lazy websocket controller loaded'));
    testMatch.same(closes, []);
    session.closed(1000, '');
  });

  test('[websocket-t175] a load that fails answers the message with a hidden error; the connection stays and the next message loads again', async () => {
    const lines = logger.$testCapture();
    const unit = lazyUnit();
    const mismatched = lazyUnit((fqn) => {
      defineSocket(fqn, 'reports.other-build');
    });
    wsServer.lazy(unit.fqn, { types: [unit.type] });
    wsServer.lazy(mismatched.fqn, { types: [mismatched.type] });
    attach();
    wsServer.mount({ controllers: [] });
    const { session, closes } = connect();
    unit.shouldFail = true;
    testMatch.like(await ask(session, unit.type, 'a'), { error: { name: HIDDEN_ERROR_NAME } });
    assert.ok(
      lines.some(
        (l) =>
          l.message === 'a lazy websocket controller could not be loaded' &&
          hasError(l, 'leyyo.websocket.lazy-load-failed'),
      ),
    );
    testMatch.same(await ask(session, unit.type, 'b'), { data: 'built b' });
    assert.equal(unit.imports, 2);
    // A class whose @OnMessage types differ from the declared ones fails its load the same way.
    testMatch.like(await ask(session, mismatched.type, 'c'), {
      error: { name: HIDDEN_ERROR_NAME },
    });
    assert.ok(lines.some((l) => hasError(l, 'leyyo.websocket.lazy-types-mismatch')));
    testMatch.same(closes, []);
    session.closed(1000, '');
  });

  test('[websocket-t185] with isAuthRequired a connection that has not authenticated never loads the class', async () => {
    const unit = lazyUnit();
    wsServer.lazy(unit.fqn, { types: [unit.type] });
    @WsController()
    class SignInSocket {
      @OnAuthenticate()
      authenticated(): void {
        return undefined;
      }
    }
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().ws({ isAuthRequired: true }).attach();
    wsServer.mount({ controllers: [SignInSocket] });
    const { session, closes } = connect();
    testMatch.like(await ask(session, unit.type, 'a'), {
      error: { name: 'leyyo.websocket.UnauthenticatedConnectionError', status: 401 },
    });
    await testTool.settle(10);
    assert.equal(unit.imports, 0);
    testMatch.same(await ask(session, 'auth', { authorization: 'Bearer x' }), { data: true });
    testMatch.same(await ask(session, unit.type, 'b'), { data: 'built b' });
    assert.equal(unit.imports, 1);
    testMatch.same(closes, []);
    session.closed(1000, '');
  });

  test('[websocket-t176] it is declared once, with valid types, before the mount, by an FQN a unit lists; its class takes only messages', () => {
    const unit = lazyUnit();
    assert.throws(
      () => {
        wsServer.lazy('not a name!', { types: ['reports.build'] });
      },
      testMatch.error({ code: 'leyyo.websocket.invalid-controller' }),
    );
    assert.throws(
      () => {
        wsServer.lazy(unit.fqn, { types: [] });
      },
      testMatch.error({ code: 'leyyo.websocket.no-types' }),
    );
    for (const type of ['auth', 'Reports.build']) {
      assert.throws(
        () => {
          wsServer.lazy(unit.fqn, { types: [type] });
        },
        testMatch.error({ code: 'leyyo.websocket.invalid-type' }),
      );
    }
    wsServer.lazy(unit.fqn, { types: [unit.type] });
    assert.throws(
      () => {
        wsServer.lazy(unit.fqn, { types: [unit.type] });
      },
      testMatch.error({ code: 'leyyo.websocket.duplicate-controller' }),
    );
    // Its type taken by an eager controller too.
    @WsController()
    class TakenSocket {
      @OnMessage(unit.type)
      build(): string {
        return 'eager';
      }
    }
    attach();
    assert.throws(
      () => wsServer.mount({ controllers: [TakenSocket] }),
      testMatch.error({ code: 'leyyo.websocket.duplicate-message' }),
    );
    assert.throws(
      () => {
        wsServer.lazy(`${unit.fqn}Later`, { types: ['reports.later'] });
      },
      testMatch.error({ code: 'leyyo.websocket.lazy-after-start' }),
    );
    // An FQN no unit lists fails the mount, not the first message.
    wsServer.$testReset();
    wsServer.lazy('test.lazy.UnlistedSocket', { types: ['reports.unlisted'] });
    assert.throws(
      () => wsServer.mount({ controllers: [] }),
      testMatch.error({ code: 'leyyo.websocket.lazy-without-unit' }),
    );
    // A class imported before the start with a connection handler.
    wsServer.$testReset();
    const withConnect = lazyUnit();
    @Fqn(withConnect.fqn)
    @WsController()
    class ConnectingSocket {
      @OnConnect()
      opened(): void {
        return undefined;
      }
    }
    wsServer.lazy(withConnect.fqn, { types: [withConnect.type] });
    assert.throws(
      () => wsServer.mount({ controllers: [ConnectingSocket] }),
      testMatch.error({ code: 'leyyo.websocket.lazy-lifecycle-handler' }),
    );
  });
});

/** The stale-record warnings about the FQN among the captured lines. */
const staleOf = (lines: readonly LogRecord[], fqn: string): number =>
  lines.filter(
    (l) => l.error?.code === 'leyyo.core.lazy.stale.record' && l.error.params?.['fqn'] === fqn,
  ).length;

interface RecordedSocket {
  readonly fqn: string;
  readonly type: string;
  /** How many times its file was imported. */
  loads: number;
}

/**
 * Registers the record of a `@Lazy()` controller, as `src/leyyo/gen/lazy.ts` does: `recorded` is
 * the type `leyyo extract` read from the class, `declared` the one the class has when it is imported
 * (they differ for a stale record). Every call gives a new FQN and type.
 */
const recordedSocket = (declared?: string): RecordedSocket => {
  sequence++;
  const fqn = `test.lazy.Recorded${String(sequence)}Socket`;
  const type = `reports.recorded${String(sequence)}-build`;
  const socket: RecordedSocket = { fqn, type, loads: 0 };
  let isDefined = false;
  const data = { options: {}, methods: [{ member: 'build', args: [type] }] };
  lazyRecords.register({
    fqn,
    kind: 'ws-controller',
    file: `src/recorded-${String(sequence)}.socket.ts`,
    data,
    hash: lazyRecords.hashOf('ws-controller', data),
    load: async () => {
      socket.loads++;
      await testTool.settle(5);
      if (!isDefined) {
        lazySocketClass(fqn, declared ?? type);
        isDefined = true;
      }
    },
  });
  return socket;
};

/** The class of a `@Lazy()` controller, as its module defines it. */
const lazySocketClass = (fqn: string, type: string): AnyClass => {
  @Lazy()
  @Fqn(fqn)
  @WsController()
  class RecordedSocket {
    @OnMessage(type)
    @Input('string')
    @Output('string')
    build(data: string): string {
      return `recorded ${data}`;
    }
  }
  return RecordedSocket;
};

describe('a @Lazy() controller (common-1665)', () => {
  test('[websocket-t199] its record routes its types without importing the class, which loads once on the first message; a stale record warns', async () => {
    const lines = logger.$testCapture();
    const socket = recordedSocket();
    const stale = recordedSocket('reports.renamed-build');
    attach();
    wsServer.mount({ controllers: [] });
    assert.ok(wsServer.types.includes(socket.type));
    assert.equal(socket.loads, 0);
    const { session, closes } = connect();
    const answers = await Promise.all([
      ask(session, socket.type, 'a'),
      ask(session, socket.type, 'b'),
    ]);
    testMatch.same(answers, [{ data: 'recorded a' }, { data: 'recorded b' }]);
    assert.equal(socket.loads, 1);
    // The class declares what its record holds: no warning.
    assert.equal(staleOf(lines, socket.fqn), 0);
    // The class of a stale record no longer handles the recorded type: a warning, and an error.
    testMatch.like(await ask(session, stale.type, 'c'), { error: {} });
    assert.equal(staleOf(lines, stale.fqn), 1);
    testMatch.same(closes, []);
    session.closed(1000, '');
  });

  test('[websocket-t200] a class with a record is mounted eagerly when it loaded at start; a record needs a type and one declaration', async () => {
    const lines = logger.$testCapture();
    const early = recordedSocket();
    const cls = lazySocketClass(early.fqn, early.type);
    attach();
    wsServer.mount({ controllers: [cls] });
    const { session } = connect();
    testMatch.same(await ask(session, early.type, 'a'), { data: 'recorded a' });
    assert.equal(early.loads, 0);
    assert.equal(staleOf(lines, early.fqn), 0);
    session.closed(1000, '');

    await wsServer.close();
    wsServer.$testReset();
    const twice = recordedSocket();
    wsServer.lazy(twice.fqn, { types: [twice.type] });
    assert.throws(
      () => wsServer.mount({ controllers: [] }),
      testMatch.error({ code: 'leyyo.websocket.duplicate-controller' }),
    );

    wsServer.$testReset();
    catalog.$testReset();
    const data = { options: {}, methods: [] };
    lazyRecords.register({
      fqn: 'test.lazy.EmptySocket',
      kind: 'ws-controller',
      file: 'src/empty.socket.ts',
      data,
      hash: lazyRecords.hashOf('ws-controller', data),
      load: () => Promise.resolve(),
    });
    assert.throws(
      () => wsServer.mount({ controllers: [] }),
      testMatch.error({ code: 'leyyo.websocket.no-types' }),
    );
  });
});
