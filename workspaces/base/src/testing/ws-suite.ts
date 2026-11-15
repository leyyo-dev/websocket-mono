import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  asl,
  CALL_REQUEST,
  callLanguage,
  ConflictError,
  defineEnricher,
  errorTexts,
  languagePolicy,
  MapErrorTextSource,
  PipelineSettings,
  ErrorDef,
  Field,
  Input,
  Output,
  provider,
  token,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { httpServer, type HttpServerOptions, type HttpServerProvider } from '@leyyo/server';
import { wsCall } from '../ws/ws-call.ctx.ts';
import {
  OnConnect,
  OnDisconnect,
  OnMessage,
  WS_CONNECTION,
  WsController,
  wsServer,
} from '../ws/server.ts';
import type { WsAnswer, WsOptions, WsProvider } from '../ws/provider.ts';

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
  @Field('integer') orderId!: number;
}

class OrderDto {
  @Field('integer') id!: number;
  @Field('text') user!: string;
}

const USER = token<string>('leyyo.websocket.suite.User');

/**
 * Sets the language of a message from its upgrade request, as a language middleware does: the tag
 * the language policy of leyyo/core negotiates.
 */
const languageDef = defineEnricher({
  fqn: 'leyyo.websocket.suite.Language',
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
const left: string[] = [];

@WsController()
class SuiteSocket {
  @OnConnect()
  joined(_input: undefined, ctx: HandlerContext): void {
    const connection = ctx.get(WS_CONNECTION);
    const user = connection.handshake.query['user'];
    if (user === undefined) {
      throw new NoUserError();
    }
    asl.set(USER, user);
    connection.join(`users.${user}`);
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
  trace(_input: undefined, ctx: HandlerContext): Record<string, unknown> {
    return {
      correlationId: asl.correlationId,
      connectionId: ctx.get(WS_CONNECTION).id,
      call: { path: wsCall.path, connectionId: wsCall.connectionId, event: wsCall.event },
      isConnectionInAsl: asl.find(WS_CONNECTION) !== undefined,
      request: {
        user: ctx.get(CALL_REQUEST).query['user'],
        header: ctx.get(CALL_REQUEST).headers['x-suite'],
        authorization: ctx.get(CALL_REQUEST).headers['authorization'],
        isInAsl: asl.find(CALL_REQUEST) !== undefined,
      },
    };
  }
}

const APP = 'https://app.test';

/** Runs the shared tests as file `file` of the provider's tests. */
export function wsSuite(
  file: number,
  attach: (ws: WsOptions) => WsProvider,
  attachHttp: (http: HttpServerOptions) => HttpServerProvider,
  connect: SuiteConnect,
): void {
  const id = (suite: number, test?: number): string =>
    `[${String(file)}.${String(suite)}${test === undefined ? '' : `.${String(test)}`}]`;
  let url = '';
  const open = (user: string | undefined, headers: Record<string, string> = {}) =>
    connect(user === undefined ? url : `${url}?user=${user}`, headers);

  beforeAll(async () => {
    const http = attachHttp({ port: 0, host: '127.0.0.1', contextPath: 'suite' });
    attach({ path: '/ws', allowedOrigins: [APP], pingIntervalMs: 1_000 });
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

  describe(`${id(1)} WebSocket server provider`, () => {
    test(`${id(1, 1)} answers a message with its handler's result, input checked`, async () => {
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

    test(`${id(1, 2)} an unknown type is answered, or sent as an error message without an answer`, async () => {
      const client = await open('ada');
      testMatch.like(await client.request('orders.nothing', {}), {
        error: { name: 'leyyo.websocket.MessageNotFoundError', params: { type: 'orders.nothing' } },
      });
      const error = client.next('error');
      client.emit('orders.nothing', {});
      testMatch.like(await error, { name: 'leyyo.websocket.MessageNotFoundError' });
      client.close();
    });

    test(`${id(1, 3)} messages run below the connection's context: its values and correlation id`, async () => {
      const client = await open('ada', { 'correlation-id': 'corr-1' });
      const first = await client.request('trace.read', {});
      const second = await client.request('trace.read', {});
      testMatch.like(first, { data: { correlationId: 'corr-1' } });
      testMatch.same(second, first);
      client.close();
    });

    test(`${id(1, 8)} writes the call fields; the connection stays out of the async local storage`, async () => {
      const client = await open('ada');
      const answer = (await client.request('trace.read', {})) as {
        data: { connectionId: string; call: Record<string, unknown>; isConnectionInAsl: boolean };
      };
      testMatch.same(answer.data.call, {
        path: '/suite/ws',
        connectionId: answer.data.connectionId,
        event: 'trace.read',
      });
      assert.equal(answer.data.isConnectionInAsl, false);
      client.close();
    });

    test(`${id(1, 9)} every message carries the upgrade request as CALL_REQUEST, out of the async local storage`, async () => {
      const client = await open('ada', { 'x-suite': 'yes' });
      const answer = (await client.request('trace.read', {})) as {
        data: { request: Record<string, unknown> };
      };
      testMatch.like(answer.data.request, { user: 'ada', header: 'yes', isInAsl: false });
      client.close();
    });

    test(`${id(1, 10)} an error answers in the language a middleware set for the message`, async () => {
      errorTexts.use(
        new MapErrorTextSource({ tr: { OrderLockedError: 'Sipariş {{orderId}} kilitli' } }),
      );
      try {
        const client = await open('ada', { 'accept-language': 'tr' });
        testMatch.like(await client.request('orders.one', { orderId: 13 }), {
          error: { name: 'OrderLockedError', message: 'Sipariş 13 kilitli' },
        });
        client.close();
      } finally {
        errorTexts.$testReset();
      }
    });

    test(`${id(1, 11)} a ping is answered by the server: pong, or the answer asked for, with its data`, async () => {
      const client = await open('ada');
      const pong = client.next('pong');
      client.emit('ping', { at: 1 });
      testMatch.same(await pong, { at: 1 });
      testMatch.same(await client.request('ping', { at: 2 }), { data: { at: 2 } });
      client.close();
    });

    test(`${id(1, 12)} an auth message replaces the credentials of the open connection`, async () => {
      const client = await open('ada', { authorization: 'Bearer old' });
      const read = async (): Promise<unknown> =>
        (
          (await client.request('trace.read', {})) as {
            data: { request: { authorization?: string } };
          }
        ).data.request.authorization;
      assert.equal(await read(), 'Bearer old');
      testMatch.same(await client.request('auth', { Authorization: 'Bearer new' }), { data: true });
      assert.equal(await read(), 'Bearer new');
      for (const wrong of [{ cookie: 'x' }, { authorization: 7 }, {}, 'Bearer x']) {
        testMatch.like(await client.request('auth', wrong), {
          error: { name: 'leyyo.websocket.InvalidCredentialsMessageError' },
        });
      }
      assert.equal(await read(), 'Bearer new');
      client.close();
    });

    test(`${id(1, 13)} a type without a handler answers in the language the application's middleware set`, async () => {
      errorTexts.use(
        new MapErrorTextSource({
          tr: { 'leyyo.websocket.MessageNotFoundError': '{{type}} mesajını alan yok' },
        }),
      );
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
        errorTexts.$testReset();
      }
    });

    test(`${id(1, 14)} an error answers in the locale the language policy accepted`, async () => {
      errorTexts.use(
        new MapErrorTextSource({
          pt: { OrderLockedError: 'Pedido {{orderId}} bloqueado' },
          'pt-BR': { OrderLockedError: 'Pedido {{orderId}} travado' },
        }),
      );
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
        errorTexts.$testReset();
        languagePolicy.$testReset();
      }
    });

    test(`${id(1, 4)} sends to a connection, a room and everyone; disconnect handlers run`, async () => {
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

    test(`${id(1, 5)} a failing connect handler closes the connection with 1008`, async () => {
      const client = await open(undefined);
      assert.equal(await client.closed, client.hasCloseCodes ? 1008 : undefined);
    });

    test(`${id(1, 6)} refuses browsers of other origins`, async () => {
      await assert.rejects(open('ada', { origin: 'https://evil.test' }));
      const allowed = await open('ada', { origin: APP });
      assert.ok('data' in (await allowed.request('orders.one', { orderId: 1 })));
      allowed.close();
    });

    test(`${id(1, 7)} closing the server closes the open connections with 1001`, async () => {
      const client = await open('ada');
      await client.request('orders.one', { orderId: 1 });
      assert.ok(wsServer.size > 0);
      const closing = client.closed;
      await wsServer.close();
      assert.equal(await closing, client.hasCloseCodes ? 1001 : undefined);
    });
  });
}
