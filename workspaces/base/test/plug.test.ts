import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  callEndpointTool,
  config,
  defineCheck,
  hub,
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
  WsProvider,
  wsServer,
  type WsAnswer,
  type WsPlug,
  type WsPlugCatalog,
  type WsPlugHost,
  type WsPlugMessage,
  type WsSendFields,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** A token `Bearer ttl-<ms>` passes and expires in `ms`; any other is refused. */
const ttlDef = defineCheck({
  fqn: 'leyyo.websocket.test.Ttl',
  contexts: ['ws'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    const ms = /^Bearer ttl-(\d+)$/.exec(ctx.find(CALL_REQUEST)?.headers['authorization'] ?? '');
    if (ms?.[1] === undefined) {
      return false;
    }
    ctx.set(AUTH_CLAIMS, { exp: (Date.now() + Number(ms[1])) / 1000 });
    return true;
  },
});
const Ttl = ttlDef.factory(() => ttlDef.decorate());

@WsController()
class PlugSocket {
  @OnAuthenticate()
  @Ttl()
  @NoInput()
  authenticated(): void {
    return undefined;
  }

  @OnMessage('orders.one')
  @Output('string')
  one(): string {
    return 'one';
  }
}

/** A plug that records what reaches it; `slow` messages wait for `release`. */
class RecordingPlug implements WsPlug {
  readonly name = 'recording';
  host: WsPlugHost | undefined;
  readonly received: string[] = [];
  release: () => void = () => undefined;
  isClosed = false;

  constructor(
    readonly types: readonly string[],
    readonly expiryGraceMs = 0,
    readonly catalog: WsPlugCatalog = { takes: [], sends: [] },
  ) {}

  mount(host: WsPlugHost): void {
    this.host = host;
  }

  async receive(message: WsPlugMessage): Promise<void> {
    this.received.push(`${message.type}:${String(message.connection.isAuthenticated)}`);
    if (message.type === 'plug.slow') {
      await new Promise<void>((resolve) => {
        this.release = resolve;
      });
    }
    message.connection.join('plug-room');
    message.answer({ data: message.connection.request.headers['authorization'] ?? null });
  }

  close(): Promise<void> {
    this.isClosed = true;
    return Promise.resolve();
  }
}

interface Opened {
  readonly session: ReturnType<typeof wsServer.open>;
  readonly sent: { type: string; data: unknown; fields: WsSendFields | undefined }[];
  readonly closes: { code: number; reason: string }[];
}

/** Opens a connection whose socket records what it sends and reports its close at once. */
function open(): Opened {
  const sent: Opened['sent'] = [];
  const closes: Opened['closes'] = [];
  const session = wsServer.open(
    {
      send: (type, data, fields) => {
        sent.push({ type, data, fields });
      },
      close: (code = 1000, reason = '') => {
        closes.push({ code, reason });
        session.closed(code, reason);
      },
    },
    { path: '/ws', query: {}, headers: {} },
  );
  return { session, sent, closes };
}

/** Sends a message and waits for its answer. */
function ask(opened: Opened, type: string, data: unknown): Promise<WsAnswer> {
  return new Promise((resolve) => {
    opened.session.receive({ type, data, answer: resolve });
  });
}

describe('plugs and the close code of credentials', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
    config.$testReset();
    await hub.stop();
    hub.$testReset();
    callEndpointTool.$testReset();
    vi.restoreAllMocks();
  });

  test('[websocket-t117] the close code of credentials is 1008, WS_AUTH_CLOSE_CODE or the setup; only 1008 or 3000-4999', async () => {
    assert.throws(
      () => FakeWsProvider.create('bad').ws({ authCloseCode: 1000 }).attach(),
      testMatch.error({ code: 'leyyo.websocket.invalid-auth-close-code' }),
    );
    const plain = FakeWsProvider.create('plain').attach();
    assert.equal(plain.authCloseCode, 1008);
    config.load({ sources: [testTool.source({ WS_AUTH_CLOSE_CODE: '4401' }, 'env')] });
    assert.equal(plain.authCloseCode, 4401);
    provider.$testClear('ws');
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().ws({ authTimeoutMs: 20, authCloseCode: 4001 }).attach();
    wsServer.mount({ controllers: [PlugSocket] });
    const late = open();
    await vi.waitFor(() => {
      testMatch.same(late.closes, [{ code: 4001, reason: 'authentication timeout' }]);
    });
  });

  test('[websocket-t118] a plug takes only free types: not reserved, not a handler’s, not another plug’s', () => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [new RecordingPlug(['orders.one'])] })
      .attach();
    assert.throws(
      () => wsServer.mount({ controllers: [PlugSocket] }),
      testMatch.error({ code: 'leyyo.websocket.plug-type-taken' }),
    );
    wsServer.$testReset();
    provider.$testClear('ws');
    FakeWsProvider.create()
      .ws({ plugs: [new RecordingPlug(['plug.a']), new RecordingPlug(['plug.a'])] })
      .attach();
    assert.throws(
      () => wsServer.mount({ controllers: [PlugSocket] }),
      testMatch.error({ code: 'leyyo.websocket.plug-type-taken' }),
    );
    wsServer.$testReset();
    provider.$testClear('ws');
    FakeWsProvider.create()
      .ws({ plugs: [new RecordingPlug(['auth'])] })
      .attach();
    assert.throws(
      () => wsServer.mount({ controllers: [PlugSocket] }),
      testMatch.error({ code: 'leyyo.websocket.invalid-type' }),
    );
  });

  test('[websocket-t150] a plug’s types and topics are call endpoints of the path; its notices are not', async () => {
    const observed: string[] = [];
    const observer = callEndpointTool.observer.bind(callEndpointTool);
    vi.spyOn(callEndpointTool, 'observer').mockImplementation((input) => {
      const mark = observer(input);
      return () => {
        observed.push(input.method ?? 'path');
        mark();
      };
    });
    const payload = { type: 'object' };
    const plug = new RecordingPlug(['plug.do'], 0, {
      takes: [{ type: 'plug.do', payload }],
      sends: [
        { type: 'plug.changed', payload, isTopic: true },
        { type: 'plug.notice', payload },
      ],
    });
    // The endpoints are kept only while the hub has a transport for them.
    hub.use(MemoryHub.create().transport());
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [plug] })
      .attach();
    wsServer.mount({ controllers: [PlugSocket] });
    const methods = callEndpointTool.declared
      .filter((e) => e.area === 'websocket' && e.target === '/ws')
      .map((e) => e.method);
    testMatch.same(methods, [undefined, 'orders.one', 'plug.do', 'plug.changed']);
    await ask(open(), 'plug.do', null);
    plug.host?.deliver('plug-room', 'plug.changed', { id: '1' });
    plug.host?.deliver('plug-room', 'plug.notice', {});
    testMatch.same(observed, ['path', 'plug.do', 'plug.changed']);
  });

  test('[websocket-t231] a hub attached after the mount learns the path, the types and the plugs’ types and topics from the server, with no warning of early endpoints', async () => {
    const lines = logger.$testCapture();
    const payload = { type: 'object' };
    const plug = new RecordingPlug(['plug.do'], 0, {
      takes: [{ type: 'plug.do', payload }],
      sends: [
        { type: 'plug.changed', payload, isTopic: true },
        { type: 'plug.notice', payload },
      ],
    });
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [plug] })
      .attach();
    wsServer.mount({ controllers: [PlugSocket] });
    testMatch.same(callEndpointTool.declared, []);
    const central = MemoryHub.create();
    hub.use(central.transport());
    const of = (channel: string): unknown[] =>
      central.sent
        .filter((s) => s.channel === channel)
        .map((s) => {
          const data = s.data as Record<string, unknown>;
          return [data['role'], data['tech'], data['target'], data['method']];
        });
    const tech = provider.get(WsProvider).library;
    testMatch.same(
      of('websocket.endpoint-declared'),
      [undefined, 'orders.one', 'plug.do', 'plug.changed'].map((m) => ['server', tech, '/ws', m]),
    );
    testMatch.same(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
    // Declared before the hub, observed at the first connection and message after it.
    await ask(open(), 'plug.do', null);
    testMatch.same(of('websocket.endpoint-observed'), [
      ['server', tech, '/ws', undefined],
      ['server', tech, '/ws', 'plug.do'],
    ]);
  });

  test('[websocket-t232] a server that closed before the hub came gives nothing to read, and warns of nothing', async () => {
    const lines = logger.$testCapture();
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
    wsServer.mount({ controllers: [PlugSocket] });
    await wsServer.close();
    const central = MemoryHub.create();
    hub.use(central.transport());
    testMatch.same(central.sent, []);
    testMatch.same(callEndpointTool.declared, []);
    testMatch.same(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
  });

  test('[websocket-t233] without a transport of the hub nothing is kept, also when the hub starts and messages come', async () => {
    const lines = logger.$testCapture();
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [new RecordingPlug(['plug.do'])] })
      .attach();
    wsServer.mount({ controllers: [PlugSocket] });
    await hub.start();
    await ask(open(), 'plug.do', null);
    testMatch.same(callEndpointTool.declared, []);
    testMatch.same(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
  });

  test('[websocket-t119] a plug gets its messages before isAuthRequired, the connection’s request, and delivers to a room', async () => {
    const plug = new RecordingPlug(['plug.do']);
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [plug], isAuthRequired: true, authCloseCode: 4401 })
      .attach();
    wsServer.mount({ controllers: [PlugSocket] });
    testMatch.like(plug.host, { hasAuthenticate: true, authCloseCode: 4401 });
    const opened = open();
    testMatch.same(await ask(opened, 'plug.do', null), { data: null });
    // The room's member has not authenticated: with isAuthRequired nothing reaches it.
    plug.host?.deliver('plug-room', 'plug.event', { id: '1' }, { position: '1@1' });
    testMatch.same(opened.sent, []);
    testMatch.same(await ask(opened, 'auth', { authorization: 'Bearer ttl-60000' }), {
      data: true,
    });
    testMatch.same(await ask(opened, 'plug.do', null), { data: 'Bearer ttl-60000' });
    plug.host?.deliver('plug-room', 'plug.event', { id: '1' }, { position: '1@1' });
    testMatch.same(opened.sent, [
      { type: 'plug.event', data: { id: '1' }, fields: { position: '1@1' } },
    ]);
    testMatch.same(plug.received, ['plug.do:false', 'plug.do:true']);
    await wsServer.close();
    assert.equal(plug.isClosed, true);
  });

  test('[websocket-t120] with a plug’s grace an expired connection takes no new message and closes once its running ones ended', async () => {
    const plug = new RecordingPlug(['plug.slow', 'plug.do'], 5_000);
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create()
      .ws({ plugs: [plug] })
      .attach();
    wsServer.mount({ controllers: [PlugSocket] });
    const opened = open();
    testMatch.same(await ask(opened, 'auth', { authorization: 'Bearer ttl-80' }), {
      data: true,
    });
    const slow = ask(opened, 'plug.slow', null);
    await vi.waitFor(() => {
      testMatch.same(plug.received, ['plug.slow:true']);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    // Expired: still open while the slow message runs; a new message is not taken.
    testMatch.same(opened.closes, []);
    opened.session.receive({ type: 'plug.do', data: null, answer: () => undefined });
    plug.release();
    testMatch.like(await slow, { data: 'Bearer ttl-80' });
    await vi.waitFor(() => {
      testMatch.same(opened.closes, [{ code: 1008, reason: 'credentials expired' }]);
    });
    testMatch.same(plug.received, ['plug.slow:true']);
  });
});
