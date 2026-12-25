import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import {
  asl,
  AUTH_CLAIMS,
  CALL_REQUEST,
  defineCheck,
  Field,
  hub,
  Input,
  NoInput,
  Output,
  permissionCheck,
  PERMISSIONS,
  provider,
  token,
  UnauthorizedError,
  type HandlerContext,
  type HubTopics,
} from '@leyyo/core';
import { Body, EventStream, Get, Post, Query } from '@leyyo/common-http';
import {
  ClientGoneError,
  Controller,
  HTTP_REQUEST,
  HTTP_RESPONSE,
  httpServer,
} from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnAuthenticate, WsController, wsServer } from '@leyyo/websocket';
import { WsLibProvider } from '@leyyo/websocket-ws';
import { wsLive } from '@leyyo/websocket-live';
import { connectLive, type Frame, type LiveClient } from './client.ts';

const TENANT = token<string>('leyyo.websocket.live.test.Tenant');

/**
 * Verifies an `auth` message as a security scheme does: `Bearer <user>.<tenant>[.<ttl ms>]`; the
 * user `ada` may list users, `bob` may not. Any other token is refused (401).
 */
const tokenDef = defineCheck({
  fqn: 'leyyo.websocket.live.test.Token',
  contexts: ['ws'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    const parts = /^Bearer (ada|bob)\.(t\d)(?:\.(\d+))?$/.exec(
      ctx.find(CALL_REQUEST)?.headers['authorization'] ?? '',
    );
    if (parts?.[1] === undefined || parts[2] === undefined) {
      return false;
    }
    ctx.set(
      AUTH_CLAIMS,
      parts[3] === undefined
        ? { sub: parts[1] }
        : { sub: parts[1], exp: (Date.now() + Number(parts[3])) / 1000 },
    );
    asl.set(TENANT, parts[2]);
    asl.set(PERMISSIONS, parts[1] === 'ada' ? ['list:app.User'] : []);
    return true;
  },
});
const LiveToken = tokenDef.factory(() => tokenDef.decorate());

@WsController()
class LiveSocket {
  @OnAuthenticate()
  @LiveToken()
  @NoInput()
  authenticated(): void {
    return undefined;
  }
}

class UserQuery {
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  expand: string | undefined;
}

class NewUser {
  @Body()
  @Field('leyyo.core.PlainText')
  name!: string;
}

/** Releases the slow route. */
let release: () => void = () => undefined;

@Controller({ path: '/users' })
class UserController {
  @Get('/pay')
  @NoInput()
  @Output('string')
  async pay(_input: undefined, ctx: HandlerContext): Promise<string> {
    paid = ctx.signal;
    await new Promise<void>((resolve) => {
      paid?.addEventListener('abort', () => {
        resolve();
      });
    });
    return 'cut';
  }

  @Get('/slow')
  @NoInput()
  @Output('string')
  async slow(): Promise<string> {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return 'slow';
  }

  @Get('/feed')
  @NoInput()
  @EventStream()
  @Output('number')
  async *feed(): AsyncIterable<number> {
    yield 1;
    await Promise.resolve();
    yield 2;
  }

  @Get('/me')
  @Input(UserQuery)
  @Output('Record<string, unknown>')
  me(input: UserQuery, ctx: HandlerContext): Record<string, unknown> {
    const response = ctx.get(HTTP_RESPONSE);
    response.setHeader('ETag', '"3"');
    response.setCookie('session', 'secret');
    const headers = ctx.get(HTTP_REQUEST).headers;
    return {
      expand: input.expand ?? null,
      authorization: headers['authorization'] ?? null,
      language: headers['accept-language'] ?? null,
      origin: headers['origin'] ?? null,
      correlationId: asl.correlationId ?? null,
    };
  }

  @Post()
  @Input(NewUser)
  @Output('Record<string, unknown>')
  create(input: NewUser): Record<string, unknown> {
    return { name: input.name };
  }
}

const permission = { action: 'list', resource: 'app.User' };

/** Hands a message of a topic to the hub, as a broker does. */
let publish: (topic: string, data: unknown) => Promise<void> = () => Promise.resolve();
const subscribed: string[] = [];
const topics: HubTopics = {
  subscribe: (list, handler) => {
    subscribed.push(...list);
    publish = (topic, data) => handler(topic, undefined, data);
    return Promise.resolve(() => Promise.resolve());
  },
};

/** What a record of the tenant says in an entity event. */
const event = (id: string, revision: number, tenant = 't1') => ({
  entity: 'app.User',
  id,
  revision,
  isolation: { tenant },
});

/** The signal of the route's outgoing calls, once it runs. */
let paid: AbortSignal | undefined;

describe('Live on a real port', () => {
  let url = '';
  const open = async (user?: string): Promise<LiveClient> => {
    const client = await connectLive(url);
    if (user !== undefined) {
      testMatch.like(await client.request('auth', { authorization: `Bearer ${user}` }), {
        data: true,
      });
    }
    return client;
  };
  const call = async (client: LiveClient, data: unknown): Promise<Frame> =>
    client.request('http', data);

  beforeAll(async () => {
    permissionCheck.use((action, resource) =>
      (asl.find(PERMISSIONS) ?? []).includes(`${action}:${resource ?? ''}`),
    );
    const http = NodeHttpProvider.create()
      .http({ port: 0, host: '127.0.0.1', contextPath: 'app' })
      .attach();
    WsLibProvider.create()
      .ws({
        path: '/ws',
        authCloseCode: 4401,
        plugs: [
          wsLive({
            calls: true,
            events: {
              topics: {
                'user.record-updated': { permission, isolation: ['tenant'] },
                'user.record-removed': { permission, isolation: ['tenant'] },
              },
              isolationOf: () => ({ tenant: asl.find(TENANT) }),
            },
          }),
        ],
      })
      .attach();
    hub.useTopics(topics);
    httpServer.mount({ controllers: [UserController] });
    wsServer.mount({ controllers: [LiveSocket] });
    await hub.start();
    await hub.whenSynced();
    const address = await http.listen();
    url = `ws://127.0.0.1:${String(address.port)}/app/ws`;
  });

  afterAll(async () => {
    await wsServer.close();
    wsServer.$testReset();
    await hub.stop();
    hub.$testReset();
    await httpServer.close();
    httpServer.$testReset();
    permissionCheck.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t127] an http message before the connection authenticated closes it, unanswered', async () => {
    const client = await open();
    client.emit({ type: 'http', id: '1', data: { method: 'GET', path: '/app/users/me' } });
    assert.equal(await client.closed, 4401);
    testMatch.same(client.pushed, []);
  });

  test('[websocket-t128] a call runs its route as the connection’s caller and answers status, safe headers and body', async () => {
    const client = await open('ada.t1');
    const first = await call(client, {
      method: 'GET',
      path: '/app/users/me?expand=roles',
      headers: { 'Accept-Language': 'tr' },
    });
    testMatch.like(first, {
      type: 'http',
      replyTo: '2',
      data: {
        status: 200,
        headers: { etag: '"3"' },
        body: {
          expand: 'roles',
          authorization: 'Bearer ada.t1',
          language: 'tr',
          origin: null,
        },
      },
    });
    const headers = (first.data as { headers: Record<string, unknown> }).headers;
    assert.equal(headers['set-cookie'], undefined);
    const second = await call(client, { method: 'GET', path: '/app/users/me' });
    const ids = [first, second].map(
      (f) => (f.data as { body: { correlationId: unknown } }).body.correlationId,
    );
    assert.equal(typeof ids[0], 'string');
    assert.notEqual(ids[0], ids[1]);
    testMatch.like(
      await call(client, { method: 'POST', path: '/app/users', body: { name: 'x' } }),
      {
        data: { status: 201, body: { name: 'x' } },
      },
    );
    testMatch.like(await call(client, { method: 'GET', path: '/app/nothing' }), {
      data: { status: 404, body: { name: 'leyyo.http.RouteNotFoundError' } },
    });
    client.close();
  });

  test('[websocket-t129] a call is refused before its route: its shape, a body without one, headers, media types, streams, Leyyo’s paths', async () => {
    const client = await open('ada.t1');
    const refused = async (data: unknown, status: number, name: string): Promise<void> => {
      testMatch.like(await call(client, data), { data: { status, body: { name } } }, name);
    };
    await refused(
      { method: 'GET', path: '/app/users/me', body: {} },
      400,
      'leyyo.websocket.live.LiveBodyNotAllowedError',
    );
    await refused(
      { method: 'POST', path: '/app/users', headers: { 'content-type': 'multipart/form-data' } },
      415,
      'leyyo.websocket.live.LiveMediaTypeUnsupportedError',
    );
    await refused(
      { method: 'GET', path: '/app/users/me', headers: { authorization: 'Bearer bob.t1' } },
      400,
      'leyyo.websocket.live.LiveHeaderNotAllowedError',
    );
    await refused(
      {
        method: 'GET',
        path: '/app/users/me',
        headers: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`x-${String(i)}`, 'v'])),
      },
      431,
      'leyyo.websocket.live.LiveHeadersTooLargeError',
    );
    await refused(
      { method: 'GET', path: '/app/users/feed', headers: { accept: 'text/event-stream' } },
      406,
      'leyyo.websocket.live.LiveStreamNotAcceptableError',
    );
    await refused(
      { method: 'GET', path: '/app/users/feed' },
      406,
      'leyyo.websocket.live.LiveStreamNotAcceptableError',
    );
    await refused(
      { method: 'GET', path: '/app/leyyo/health' },
      404,
      'leyyo.http.RouteNotFoundError',
    );
    // A JSON content type is taken as it is.
    testMatch.like(
      await call(client, {
        method: 'POST',
        path: '/app/users',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: { name: 'y' },
      }),
      { data: { status: 201 } },
    );
    // A message of another shape is the base package's error message.
    testMatch.like(await call(client, { method: 'TRACE', path: '/app/users/me' }), {
      type: 'error',
      data: { name: 'leyyo.websocket.live.InvalidLiveMessageError', params: { field: 'method' } },
    });
    const error = client.next('error');
    client.emit({ type: 'http', data: { method: 'GET', path: '/app/users/me' } });
    testMatch.like(await error, {
      data: { name: 'leyyo.websocket.live.InvalidLiveMessageError', params: { field: 'id' } },
    });
    client.close();
  });

  test('[websocket-t187] a message never sets authorization, cookie, host, the forwarding or trace headers', async () => {
    const client = await open('ada.t1');
    for (const [name, value] of [
      ['authorization', 'Bearer bob.t1'],
      ['Cookie', 'session=other'],
      ['host', 'evil.test'],
      ['forwarded', 'for=203.0.113.7'],
      ['x-forwarded-for', '203.0.113.7'],
      ['x-real-ip', '203.0.113.7'],
      ['traceparent', '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'],
      ['baggage', 'tenant=t2'],
    ] as const) {
      testMatch.like(
        await client.request('http', {
          method: 'GET',
          path: '/app/users/me',
          headers: { [name]: value },
        }),
        { data: { status: 400, body: { name: 'leyyo.websocket.live.LiveHeaderNotAllowedError' } } },
        name,
      );
    }
    client.close();
  });

  test('[websocket-t130] subscribe needs an authenticated caller who may list the topic’s entity, and a declared topic', async () => {
    const anonymous = await open();
    testMatch.like(await anonymous.request('subscribe', { topics: ['user.record-updated'] }), {
      type: 'error',
      data: { name: 'leyyo.websocket.UnauthenticatedConnectionError' },
    });
    anonymous.close();
    const bob = await open('bob.t1');
    testMatch.like(await bob.request('subscribe', { topics: ['user.record-updated'] }), {
      type: 'error',
      data: {
        name: 'leyyo.websocket.live.LiveSubscriptionForbiddenError',
        params: { topic: 'user.record-updated' },
      },
    });
    bob.close();
    const ada = await open('ada.t1');
    testMatch.like(await ada.request('subscribe', { topics: ['order.record-updated'] }), {
      type: 'error',
      data: { name: 'leyyo.websocket.live.LiveTopicNotFoundError' },
    });
    testMatch.like(await ada.request('subscribe', { topics: [] }), {
      type: 'error',
      data: { name: 'leyyo.websocket.live.InvalidLiveMessageError', params: { field: 'topics' } },
    });
    testMatch.same(await ada.request('subscribe', { topics: ['user.record-updated'] }), {
      type: 'subscribe',
      replyTo: '4',
      data: { topics: ['user.record-updated'] },
    });
    ada.close();
    testMatch.same([...subscribed].sort(), ['user.record-removed', 'user.record-updated']);
  });

  test('[websocket-t131] an event of the hub reaches the room of its topic and tenant once, thin, with its position', async () => {
    const ada = await open('ada.t1');
    const other = await open('ada.t2');
    for (const client of [ada, other]) {
      await client.request('subscribe', { topics: ['user.record-updated'] });
    }
    const arrived = ada.next('user.record-updated');
    await publish('user.record-updated', {
      ...event('u1', 8),
      fields: ['name'],
      by: { user: 'x' },
    });
    testMatch.same(await arrived, {
      type: 'user.record-updated',
      data: { id: 'u1', revision: 8 },
      position: '8@u1',
    });
    // Heard twice (a broker delivers again): not sent again.
    await publish('user.record-updated', event('u1', 8));
    // Of another shape, without its tenant, of another topic: dropped.
    await publish('user.record-updated', { id: 'u2' });
    await publish('user.record-updated', { id: 'u3', revision: 1 });
    await publish('user.record-removed', event('u1', 9));
    const last = ada.next('user.record-updated');
    await publish('user.record-updated', event('u1', 10));
    await last;
    testMatch.same(
      ada.pushed.map((f) => f.position),
      ['8@u1', '10@u1'],
    );
    testMatch.same(other.pushed, []);
    ada.close();
    other.close();
  });

  test('[websocket-t132] subscribe with since sends the events missed from the buffer, or resync when it no longer reaches back', async () => {
    await publish('user.record-updated', event('s1', 1, 't3'));
    await publish('user.record-updated', event('s1', 2, 't3'));
    await publish('user.record-updated', event('s2', 1, 't3'));
    await publish('user.record-removed', event('s1', 3, 't3'));
    const client = await open('ada.t3');
    const answer = await client.request('subscribe', {
      topics: ['user.record-updated', 'user.record-removed'],
      since: { 'user.record-updated': '2@s1', 'user.record-removed': 'gone' },
    });
    testMatch.like(answer, { data: { topics: ['user.record-updated', 'user.record-removed'] } });
    await vi.waitFor(() => {
      assert.equal(client.pushed.length, 2);
    });
    testMatch.same(client.pushed, [
      { type: 'user.record-updated', data: { id: 's2', revision: 1 }, position: '1@s2' },
      { type: 'resync', data: { topic: 'user.record-removed' } },
    ]);
    // One position for every topic.
    const again = await open('ada.t3');
    await again.request('subscribe', { topics: ['user.record-updated'], since: '1@s1' });
    await vi.waitFor(() => {
      testMatch.same(
        again.pushed.map((f) => f.position),
        ['2@s1', '1@s2'],
      );
    });
    client.close();
    again.close();
  });

  test('[websocket-t261] a query name of the prototype of objects is a name like any other, as over HTTP', async () => {
    const client = await open('ada.t1');
    const dispatch = vi.spyOn(httpServer, 'dispatch');
    await call(client, {
      method: 'GET',
      path: '/app/users/me?constructor=x&toString=1&toString=2&__proto__=a&__proto__=b',
    });
    const query = dispatch.mock.calls[0]?.[0].query ?? {};
    dispatch.mockRestore();
    testMatch.same(Object.entries(query), [
      ['constructor', 'x'],
      ['toString', ['1', '2']],
      ['__proto__', ['a', 'b']],
    ]);
    assert.equal(Object.getPrototypeOf(query), Object.prototype);
    client.close();
  });

  test('[websocket-t266] a client that goes away ends the outgoing calls of the route it called', async () => {
    const client = await open('ada.t1');
    client.emit({ type: 'http', id: 'pay', data: { method: 'GET', path: '/app/users/pay' } });
    await vi.waitFor(() => {
      assert.equal(paid?.aborted, false);
    });
    client.close();
    await vi.waitFor(() => {
      assert.ok(paid?.reason instanceof ClientGoneError);
    });
  });

  test('[websocket-t133] unsubscribe leaves the topic’s room', async () => {
    const client = await open('ada.t4');
    await client.request('subscribe', { topics: ['user.record-updated'] });
    testMatch.same(await client.request('unsubscribe', { topics: ['user.record-updated'] }), {
      type: 'unsubscribe',
      replyTo: '3',
      data: { topics: ['user.record-updated'] },
    });
    await publish('user.record-updated', event('x1', 1, 't4'));
    testMatch.like(
      await client.request('unsubscribe', { topics: ['user.record-updated'], since: 'x' }),
      {
        type: 'error',
        data: { params: { field: 'since' } },
      },
    );
    testMatch.same(client.pushed, []);
    client.close();
  });

  test('[websocket-t134] at the expiry the running calls answer, no new message is taken, then the connection closes', async () => {
    const client = await open('ada.t1.300');
    const slow = call(client, { method: 'GET', path: '/app/users/slow' });
    await new Promise((resolve) => setTimeout(resolve, 450));
    // Expired while the slow call runs: a new message is not taken.
    let isAnswered = false;
    void call(client, { method: 'GET', path: '/app/users/me' }).then(() => {
      isAnswered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    testMatch.like(await slow, { data: { status: 200, body: 'slow' } });
    assert.equal(await client.closed, 4401);
    assert.equal(isAnswered, false);
  });
});
