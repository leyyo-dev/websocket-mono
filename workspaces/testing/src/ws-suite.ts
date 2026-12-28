import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  asl,
  callHandler,
  AUTH_CLAIMS,
  CALL_REQUEST,
  callLanguage,
  ConflictError,
  defineCheck,
  defineEnricher,
  errorI18n,
  languagePolicy,
  PipelineSettings,
  ErrorDef,
  Field,
  Input,
  NoInput,
  Output,
  provider,
  token,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { httpServer, type HttpServerOptions, type HttpServerProvider } from '@leyyo/server';
import {
  OnAuthenticate,
  OnConnect,
  OnDisconnect,
  OnMessage,
  WS_CONNECTION,
  wsCall,
  WsController,
  wsServer,
  type WsAnswer,
  type WsOptions,
  type WsProvider,
} from '@leyyo/websocket';
import { FQN } from './leyyo/namespace.ts';

/**
 * The behaviour every WebSocket server provider must have, run against a real port with the
 * provider's own client:
 * `wsSuite(1, (ws) => WsLibProvider.create().ws(ws).attach(), (http) => NodeHttpProvider.create().http(http).attach(), connect)`.
 */

/** A client of the provider's protocol, as the suite drives it. */
export interface SuiteClient {
  /** Sends a message and waits for its answer. */
  request(type: string, data: unknown): Promise<WsAnswer>;
  /** Sends a message without asking for an answer. */
  emit(type: string, data: unknown): void;
  /** The next message of a type the server sends unasked. */
  next(type: string): Promise<unknown>;
  /** Settles once the connection closed, with its close code when the protocol carries one. */
  readonly closed: Promise<number | undefined>;
  /** Whether close codes reach the client (plain WebSocket); Socket.IO carries none. */
  readonly hasCloseCodes: boolean;
  close(): void;
}

/** Opens a client on `url` (`ws://127.0.0.1:port/suite/ws`), with these upgrade headers. */
export type SuiteConnect = (
  url: string,
  headers: Readonly<Record<string, string>>,
) => Promise<SuiteClient>;

@ErrorDef({ message: 'Order {{orderId}} is locked' })
class OrderLockedError extends ConflictError {}

@ErrorDef({ message: 'The connection has no user' })
class NoUserError extends UnauthorizedError {}

class OrderIdDto {
  @Field('leyyo.core.Integer')
  orderId!: number;
}

class OrderDto {
  @Field('leyyo.core.Integer')
  id!: number;
  @Field('leyyo.core.PlainText')
  user!: string;
}

@ErrorDef({ message: 'The token is not valid' })
class BadTokenError extends UnauthorizedError {}

const USER = token<string>(FQN.of('User'));

/** What the last `@OnAuthenticate` run saw: the token, and whether the connection had authenticated. */
const SIGNED_IN = token<{ readonly token: string; readonly wasAuthenticated: boolean }>(
  FQN.of('SignedIn'),
);

/** The connection ids by the `user` of their query, written by `@OnConnect`. */
const ids = new Map<string, string>();

/**
 * Verifies the credentials of an `auth` message as a security scheme does: a token of the form
 * `Bearer good...` passes and writes its claims, any other is refused (401). `Bearer good-ttl-<n>`
 * expires in `n` seconds (`exp`, as a JWT carries it).
 */
const tokenDef = defineCheck({
  fqn: FQN.of('Token'),
  contexts: ['ws'],
  failure: BadTokenError,
  callback: (ctx: HandlerContext) => {
    const header = ctx.find(CALL_REQUEST)?.headers['authorization'] ?? '';
    if (!header.startsWith('Bearer good')) {
      return false;
    }
    const ttl = /^Bearer good-ttl-(\d+)$/.exec(header)?.[1];
    ctx.set(
      AUTH_CLAIMS,
      ttl === undefined ? { sub: 'suite' } : { sub: 'suite', exp: Date.now() / 1000 + Number(ttl) },
    );
    return true;
  },
});
const SuiteToken = tokenDef.factory(() => tokenDef.decorate());

/** The connection's deadline in `wsAuthSuite`. */
const AUTH_TIMEOUT_MS = 500;

/**
 * Sets the language of a message from its upgrade request, as a language middleware does: the tag
 * the language policy of leyyo/core negotiates.
 */
const languageDef = defineEnricher({
  fqn: FQN.of('Language'),
  contexts: ['ws'],
  callback: (ctx: HandlerContext) => {
    const header = ctx.find(CALL_REQUEST)?.headers['accept-language'];
    const tag = header === undefined ? undefined : languagePolicy.negotiate(header);
    if (tag !== undefined) {
      callLanguage.set(tag);
    }
  },
});
const SuiteLanguage = languageDef.factory(() => languageDef.decorate());

/**
 * Verifies the credentials of the upgrade request on connect, as a security scheme on an
 * `@OnConnect` handler does: `Bearer good-ttl-<n>` writes claims that expire in `n` seconds; a
 * connection without such a header passes without claims.
 */
const connectClaimsDef = defineEnricher({
  fqn: FQN.of('ConnectClaims'),
  contexts: ['ws'],
  callback: (ctx: HandlerContext) => {
    const header = ctx.find(CALL_REQUEST)?.headers['authorization'] ?? '';
    const ttl = /^Bearer good-ttl-(\d+)$/.exec(header)?.[1];
    if (ttl !== undefined) {
      ctx.set(AUTH_CLAIMS, { sub: 'suite', exp: Date.now() / 1000 + Number(ttl) });
    }
  },
});
const SuiteConnectClaims = connectClaimsDef.factory(() => connectClaimsDef.decorate());
const left: string[] = [];

@WsController()
class SuiteSocket {
  @OnConnect()
  @SuiteConnectClaims()
  @NoInput()
  joined(_input: undefined, ctx: HandlerContext): void {
    const connection = ctx.get(WS_CONNECTION);
    const user = connection.handshake.query['user'];
    if (user === undefined) {
      throw new NoUserError();
    }
    asl.set(USER, user);
    ids.set(user, connection.id);
    connection.join(`users.${user}`);
  }

  @OnAuthenticate()
  @SuiteToken()
  @NoInput()
  authenticated(_input: undefined, ctx: HandlerContext): void {
    asl.set(SIGNED_IN, {
      token: ctx.get(CALL_REQUEST).headers['authorization'] ?? '',
      wasAuthenticated: ctx.get(WS_CONNECTION).isAuthenticated,
    });
  }

  @OnDisconnect()
  left(): void {
    left.push(asl.get(USER));
  }

  @OnMessage('orders.one')
  @SuiteLanguage()
  @Input(OrderIdDto)
  @Output(OrderDto)
  one(input: OrderIdDto): Promise<OrderDto> {
    if (input.orderId === 13) {
      return Promise.reject(new OrderLockedError({ orderId: 13 }));
    }
    return Promise.resolve(
      Object.assign(new OrderDto(), { id: input.orderId, user: asl.get(USER) }),
    );
  }

  @OnMessage('trace.read')
  @NoInput()
  @Output('Record<string, unknown>')
  trace(_input: undefined, ctx: HandlerContext): Record<string, unknown> {
    return {
      correlationId: asl.correlationId,
      connectionId: ctx.get(WS_CONNECTION).id,
      call: {
        path: wsCall.path,
        connectionId: wsCall.connectionId,
        event: wsCall.event,
        source: callHandler.source,
      },
      isConnectionInAsl: asl.find(WS_CONNECTION) !== undefined,
      isAuthenticated: ctx.get(WS_CONNECTION).isAuthenticated,
      signedIn: asl.find(SIGNED_IN) ?? null,
      request: {
        user: ctx.get(CALL_REQUEST).query['user'],
        header: ctx.get(CALL_REQUEST).headers['x-suite'],
        authorization: ctx.get(CALL_REQUEST).headers['authorization'],
        ip: ctx.get(CALL_REQUEST).ip,
        peer: ctx.get(CALL_REQUEST).peer,
        isInAsl: asl.find(CALL_REQUEST) !== undefined,
      },
    };
  }
}

const APP = 'https://app.test';

/** Runs the shared tests (`_file`, the number of the test file, is kept for the callers). */
export function wsSuite(
  _file: number,
  attach: (ws: WsOptions) => WsProvider,
  attachHttp: (http: HttpServerOptions) => HttpServerProvider,
  connect: SuiteConnect,
): void {
  let url = '';
  const open = (user: string | undefined, headers: Record<string, string> = {}) =>
    connect(user === undefined ? url : `${url}?user=${user}`, headers);

  beforeAll(async () => {
    const http = attachHttp({ port: 0, host: '127.0.0.1', contextPath: 'suite' });
    attach({ path: '/ws', allowedOrigins: [APP], pingIntervalMs: 1_000, isAuthRequired: false });
    httpServer.mount({ controllers: [] });
    // The language enricher of the application runs for every message, a type without a handler too.
    wsServer.mount({
      controllers: [SuiteSocket],
      pipeline: new PipelineSettings().use(languageDef),
    });
    const address = await http.listen();
    url = `ws://127.0.0.1:${String(address.port)}/suite/ws`;
  });

  afterAll(async () => {
    await wsServer.close();
    wsServer.$testReset();
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  describe(`WebSocket server provider`, () => {
    test(`[websocket-t32] answers a message with its handler's result, input checked`, async () => {
      const client = await open('ada');
      testMatch.same(await client.request('orders.one', { orderId: 7 }), {
        data: { id: 7, user: 'ada' },
      });
      const locked = await client.request('orders.one', { orderId: 13 });
      testMatch.like(locked, {
        error: { name: 'OrderLockedError', params: { orderId: 13 } },
      });
      const invalid = await client.request('orders.one', { orderId: 'x' });
      assert.ok((invalid as { error?: { name?: unknown } } | undefined)?.error?.name !== undefined);
      client.close();
    });

    test(`[websocket-t33] an unknown type is answered, or sent as an error message without an answer`, async () => {
      const client = await open('ada');
      testMatch.like(await client.request('orders.nothing', {}), {
        error: { name: 'leyyo.websocket.MessageNotFoundError', params: { type: 'orders.nothing' } },
      });
      const error = client.next('error');
      client.emit('orders.nothing', {});
      testMatch.like(await error, { name: 'leyyo.websocket.MessageNotFoundError' });
      client.close();
    });

    test(`[websocket-t34] messages run below the connection's context: its values and correlation id`, async () => {
      const client = await open('ada', { 'correlation-id': 'corr-1' });
      const first = await client.request('trace.read', {});
      const second = await client.request('trace.read', {});
      testMatch.like(first, { data: { correlationId: 'corr-1' } });
      testMatch.same(second, first);
      client.close();
    });

    test(`[websocket-t35] writes the call fields; the connection stays out of the async local storage`, async () => {
      const client = await open('ada');
      const answer = (await client.request('trace.read', {})) as {
        data: { connectionId: string; call: Record<string, unknown>; isConnectionInAsl: boolean };
      };
      testMatch.same(answer.data.call, {
        path: '/suite/ws',
        connectionId: answer.data.connectionId,
        event: 'trace.read',
        source: 'trace.read',
      });
      assert.equal(answer.data.isConnectionInAsl, false);
      client.close();
    });

    test(`[websocket-t36] every message carries the upgrade request as CALL_REQUEST, out of the async local storage`, async () => {
      const client = await open('ada', { 'x-suite': 'yes' });
      const answer = (await client.request('trace.read', {})) as {
        data: { request: Record<string, unknown> };
      };
      testMatch.like(answer.data.request, { user: 'ada', header: 'yes', isInAsl: false });
      client.close();
    });

    test(`[websocket-t169] the peer is the socket's address; a client's X-Forwarded-For never changes it`, async () => {
      const client = await open('ada', {
        'x-forwarded-for': '203.0.113.7',
        'x-real-ip': '203.0.113.7',
      });
      const answer = (await client.request('trace.read', {})) as {
        data: { request: { ip?: string; peer?: string } };
      };
      const { ip, peer } = answer.data.request;
      assert.match(peer ?? '', /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/);
      assert.equal(ip, peer);
      client.close();
    });

    test(`[websocket-t37] an error answers in the language a middleware set for the message`, async () => {
      const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
        tr: { OrderLockedError: 'Sipariş {{orderId}} kilitli' },
      };
      errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
      try {
        const client = await open('ada', { 'accept-language': 'tr' });
        testMatch.like(await client.request('orders.one', { orderId: 13 }), {
          error: { name: 'OrderLockedError', message: 'Sipariş 13 kilitli' },
        });
        client.close();
      } finally {
        errorI18n.$testReset();
      }
    });

    test(`[websocket-t38] an answer names its language: the locale of its texts, only when it has some`, async () => {
      const client = await open('ada', { 'accept-language': 'tr' });
      // Data of a message whose middleware set a language.
      testMatch.like(await client.request('orders.one', { orderId: 2 }), {
        data: { id: 2 },
        language: 'tr',
      });
      // An error without error texts carries no text of the call.
      const plain = await client.request('orders.one', { orderId: 13 });
      assert.equal(plain.language, undefined);
      const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
        tr: { OrderLockedError: 'Sipariş {{orderId}} kilitli' },
      };
      errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
      try {
        testMatch.like(await client.request('orders.one', { orderId: 13 }), {
          error: { message: 'Sipariş 13 kilitli' },
          language: 'tr',
        });
      } finally {
        errorI18n.$testReset();
      }
      client.close();
      // A message whose caller asked for no language names none.
      const other = await open('bob');
      const answer = await other.request('orders.one', { orderId: 3 });
      testMatch.like(answer, { data: { id: 3 } });
      assert.equal(answer.language, undefined);
      other.close();
    });

    test(`[websocket-t39] a ping is answered by the server: pong, or the answer asked for, with its data`, async () => {
      const client = await open('ada');
      const pong = client.next('pong');
      client.emit('ping', { at: 1 });
      testMatch.same(await pong, { at: 1 });
      testMatch.same(await client.request('ping', { at: 2 }), { data: { at: 2 } });
      client.close();
    });

    test(`[websocket-t40] an auth message is verified by @OnAuthenticate; its credentials replace the connection's`, async () => {
      const client = await open('ada', { authorization: 'Bearer old' });
      const read = async (): Promise<Record<string, unknown>> => {
        const answer = (await client.request('trace.read', {})) as {
          data: {
            request: { authorization?: string };
            isAuthenticated: boolean;
            signedIn: unknown;
          };
        };
        return {
          authorization: answer.data.request.authorization,
          isAuthenticated: answer.data.isAuthenticated,
          signedIn: answer.data.signedIn,
        };
      };
      testMatch.same(await read(), {
        authorization: 'Bearer old',
        isAuthenticated: false,
        signedIn: null,
      });
      testMatch.same(await client.request('auth', { Authorization: 'Bearer good-1' }), {
        data: true,
      });
      testMatch.same(await read(), {
        authorization: 'Bearer good-1',
        isAuthenticated: true,
        signedIn: { token: 'Bearer good-1', wasAuthenticated: false },
      });
      // A message of another shape is answered with its error; the connection keeps what it had.
      for (const wrong of [{ cookie: 'x' }, { authorization: 7 }, {}, 'Bearer x']) {
        testMatch.like(await client.request('auth', wrong), {
          error: { name: 'leyyo.websocket.InvalidCredentialsMessageError' },
        });
      }
      testMatch.like(await read(), { authorization: 'Bearer good-1', isAuthenticated: true });
      // A new token before the old one expires: the handler runs again.
      testMatch.same(await client.request('auth', { authorization: 'Bearer good-2' }), {
        data: true,
      });
      testMatch.like(await read(), {
        authorization: 'Bearer good-2',
        signedIn: { token: 'Bearer good-2', wasAuthenticated: true },
      });
      // A token the handler refuses is answered with its error, then the connection is closed: the
      // refused handler may have left a part of the new identity in its context.
      const closed = client.closed;
      testMatch.like(await client.request('auth', { authorization: 'Bearer bad' }), {
        // The status travels beside the params; the error's own `$` params never leave.
        error: {
          name: 'BadTokenError',
          status: 401,
          params: { middleware: 'leyyo.websocket.suite.Token' },
        },
      });
      assert.equal(await closed, client.hasCloseCodes ? 1008 : undefined);
    });

    test(`[websocket-t183] a connection whose identity was verified on connect is closed when it expires (1008)`, async () => {
      // The abuse case: a token checked once by the connect handler must not keep the connection
      // open past its expiry, with no auth message ever sent.
      const verified = await open('gus', { authorization: 'Bearer good-ttl-1' });
      const plain = await open('hal');
      testMatch.same(await verified.request('ping', { at: 1 }), { data: { at: 1 } });
      assert.equal(await verified.closed, verified.hasCloseCodes ? 1008 : undefined);
      testMatch.same(await plain.request('ping', { at: 2 }), { data: { at: 2 } });
      plain.close();
    });

    test(`[websocket-t41] a type without a handler answers in the language the application's middleware set`, async () => {
      const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
        tr: { 'leyyo.websocket.MessageNotFoundError': '{{type}} mesajını alan yok' },
      };
      errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
      try {
        const client = await open('ada', { 'accept-language': 'tr' });
        testMatch.like(await client.request('orders.nothing', {}), {
          error: {
            name: 'leyyo.websocket.MessageNotFoundError',
            message: 'orders.nothing mesajını alan yok',
          },
        });
        client.close();
      } finally {
        errorI18n.$testReset();
      }
    });

    test(`[websocket-t42] an error answers in the locale the language policy accepted`, async () => {
      const translations: Readonly<Record<string, Readonly<Record<string, string>>>> = {
        pt: { OrderLockedError: 'Pedido {{orderId}} bloqueado' },
        'pt-BR': { OrderLockedError: 'Pedido {{orderId}} travado' },
      };
      errorI18n.use({ text: (key, locale) => translations[locale]?.[key] });
      const ask = async (): Promise<unknown> => {
        const client = await open('ada', { 'accept-language': 'pt-br' });
        const answer = await client.request('orders.one', { orderId: 13 });
        client.close();
        return answer;
      };
      try {
        // The default policy of leyyo/core keeps the language only.
        testMatch.like(await ask(), { error: { message: 'Pedido 13 bloqueado' } });
        // A locale package's policy (@leyyo/i18n-locale) keeps the region.
        languagePolicy.use({
          accept: (tag) => new Intl.Locale(tag).toString(),
          negotiate: (header) => new Intl.Locale(header).toString(),
          languageOf: (tag) => new Intl.Locale(tag).language,
        });
        testMatch.like(await ask(), { error: { message: 'Pedido 13 travado' } });
      } finally {
        errorI18n.$testReset();
        languagePolicy.$testReset();
      }
    });

    test(`[websocket-t43] sends to a connection, a room and everyone; disconnect handlers run`, async () => {
      const ada = await open('ada');
      const bob = await open('bob');
      const toBob = bob.next('news');
      await wsServer.toRoom('users.bob', 'news', { to: 'bob' });
      testMatch.same(await toBob, { to: 'bob' });
      const adaAll = ada.next('all');
      const bobAll = bob.next('all');
      await wsServer.broadcast('all', { n: 1 });
      testMatch.same(await Promise.all([adaAll, bobAll]), [{ n: 1 }, { n: 1 }]);
      const ids = await ada.request('trace.read', {});
      const direct = ada.next('direct');
      const connectionId = (ids as { data: { connectionId: string } }).data.connectionId;
      assert.equal(wsServer.send(connectionId, 'direct', 'hi'), true);
      assert.equal(await direct, 'hi');
      assert.equal(wsServer.send('nobody', 'direct', 'hi'), false);
      ada.close();
      bob.close();
      await Promise.all([ada.closed, bob.closed]);
      await vi.waitFor(() => {
        testMatch.same([...left].sort(), testMatch.someOf(['ada', 'bob']));
      });
    });

    test(`[websocket-t44] a failing connect handler closes the connection with 1008`, async () => {
      const client = await open(undefined);
      assert.equal(await client.closed, client.hasCloseCodes ? 1008 : undefined);
    });

    test(`[websocket-t45] refuses browsers of other origins`, async () => {
      await assert.rejects(open('ada', { origin: 'https://evil.test' }));
      const allowed = await open('ada', { origin: APP });
      assert.ok('data' in (await allowed.request('orders.one', { orderId: 1 })));
      allowed.close();
    });

    test(`[websocket-t46] closing the server closes the open connections with 1001`, async () => {
      const client = await open('ada');
      await client.request('orders.one', { orderId: 1 });
      assert.ok(wsServer.size > 0);
      const closing = client.closed;
      await wsServer.close();
      assert.equal(await closing, client.hasCloseCodes ? 1001 : undefined);
    });
  });
}

/**
 * The authentication by the first message every WebSocket server provider must have, with the
 * required mode on and a deadline (`isAuthRequired`, `authTimeoutMs`), run against a real port
 * with the provider's own client; a test file of its own, since one process holds one server.
 */
export function wsAuthSuite(
  _file: number,
  attach: (ws: WsOptions) => WsProvider,
  attachHttp: (http: HttpServerOptions) => HttpServerProvider,
  connect: SuiteConnect,
): void {
  let url = '';
  const open = (user: string) => connect(`${url}?user=${user}`, {});
  const unauthenticated = { error: { name: 'leyyo.websocket.UnauthenticatedConnectionError' } };

  beforeAll(async () => {
    const http = attachHttp({ port: 0, host: '127.0.0.1', contextPath: 'suite' });
    attach({ path: '/ws', isAuthRequired: true, authTimeoutMs: AUTH_TIMEOUT_MS });
    httpServer.mount({ controllers: [] });
    wsServer.mount({ controllers: [SuiteSocket] });
    const address = await http.listen();
    url = `ws://127.0.0.1:${String(address.port)}/suite/ws`;
  });

  afterAll(async () => {
    await wsServer.close();
    wsServer.$testReset();
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  describe(`authentication by the first message`, () => {
    test(`[websocket-t47] before it authenticated a connection is refused every message but auth and ping`, async () => {
      const client = await open('ada');
      testMatch.like(await client.request('orders.one', { orderId: 7 }), unauthenticated);
      // No word of which types have a handler.
      testMatch.like(await client.request('orders.nothing', {}), unauthenticated);
      const error = client.next('error');
      client.emit('orders.one', { orderId: 7 });
      testMatch.like(await error, { name: 'leyyo.websocket.UnauthenticatedConnectionError' });
      testMatch.same(await client.request('ping', { at: 1 }), { data: { at: 1 } });
      testMatch.same(await client.request('auth', { authorization: 'Bearer good' }), {
        data: true,
      });
      testMatch.same(await client.request('orders.one', { orderId: 7 }), {
        data: { id: 7, user: 'ada' },
      });
      client.close();
      // A refused token closes the connection after its answer, also before it authenticated.
      const refused = await open('ada');
      const closed = refused.closed;
      testMatch.like(await refused.request('auth', { authorization: 'Bearer bad' }), {
        error: { name: 'BadTokenError' },
      });
      assert.equal(await closed, refused.hasCloseCodes ? 1008 : undefined);
    });

    test(`[websocket-t239] a message sent right behind the auth, before its answer, is not refused: it waits for the auth and runs once the token passed`, async () => {
      const client = await open('gul');
      // Both frames leave before any answer comes, as a client does that sends at open.
      const [signed, order] = await Promise.all([
        client.request('auth', { authorization: 'Bearer good' }),
        client.request('orders.one', { orderId: 7 }),
      ]);
      testMatch.same(signed, { data: true });
      testMatch.same(order, { data: { id: 7, user: 'gul' } });
      // A refused token behind which messages wait is not run here: on a real socket the second
      // frame may come after the close (websocket-t235 covers it on the server).
      client.close();
    });

    test(`[websocket-t48] no send, broadcast or room message reaches a connection before it authenticated`, async () => {
      const client = await open('bob');
      const all = client.next('all');
      const news = client.next('news');
      const direct = client.next('direct');
      await vi.waitFor(() => {
        assert.ok(ids.has('bob'));
      });
      const connectionId = ids.get('bob') ?? '';
      // The connect handler passed: only the missing authentication holds the messages back.
      testMatch.same(await client.request('ping', null), { data: null });
      assert.equal(wsServer.send(connectionId, 'direct', 1), false);
      await wsServer.broadcast('all', { n: 1 });
      await wsServer.toRoom('users.bob', 'news', { n: 1 });
      testMatch.same(await client.request('auth', { authorization: 'Bearer good' }), {
        data: true,
      });
      assert.equal(wsServer.send(connectionId, 'direct', 2), true);
      await wsServer.broadcast('all', { n: 2 });
      await wsServer.toRoom('users.bob', 'news', { n: 2 });
      // Frames keep their order: a message sent before would have come first.
      testMatch.same(await Promise.all([direct, all, news]), [2, { n: 2 }, { n: 2 }]);
      client.close();
    });

    test(`[websocket-t49] the deadline closes a connection that has not authenticated (1008); one that did stays`, async () => {
      const late = await open('cem');
      const early = await open('dia');
      testMatch.same(await early.request('auth', { authorization: 'Bearer good' }), {
        data: true,
      });
      // A refused token does not stop the deadline.
      testMatch.like(await late.request('auth', { authorization: 'Bearer bad' }), {
        error: { name: 'BadTokenError' },
      });
      assert.equal(await late.closed, late.hasCloseCodes ? 1008 : undefined);
      await new Promise((resolve) => setTimeout(resolve, AUTH_TIMEOUT_MS));
      testMatch.same(await early.request('ping', { at: 1 }), { data: { at: 1 } });
      early.close();
    });

    test(`[websocket-t50] a connection is closed when its credentials expire (1008), unless it sent new ones`, async () => {
      const expiring = await open('eda');
      const renewed = await open('fan');
      for (const client of [expiring, renewed]) {
        testMatch.same(await client.request('auth', { authorization: 'Bearer good-ttl-1' }), {
          data: true,
        });
      }
      // New credentials without an expiry, before the first ones expire.
      testMatch.same(await renewed.request('auth', { authorization: 'Bearer good' }), {
        data: true,
      });
      assert.equal(await expiring.closed, expiring.hasCloseCodes ? 1008 : undefined);
      await new Promise((resolve) => setTimeout(resolve, 300));
      testMatch.same(await renewed.request('ping', { at: 1 }), { data: { at: 1 } });
      renewed.close();
    });
  });
}
