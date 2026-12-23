import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import type { HttpUpgrade } from '@leyyo/server';
import type {
  WsHandshake,
  WsInbound,
  WsRawPath,
  WsRefusal,
  WsSessions,
  WsSocket,
  WsUpgradeSource,
} from '@leyyo/websocket';
import { SocketIoProvider, type SocketIoOptions } from '@leyyo/websocket-socketio';
import { io, type Socket as ClientSocket } from 'socket.io-client';
import { connectOver } from './client.ts';

const PATH = '/edge/ws';
const APP = 'https://app.test';

/** What a test's sessions saw, and how they answer. */
interface Seen {
  readonly authorized: WsHandshake[];
  readonly opened: WsHandshake[];
  readonly sockets: WsSocket[];
  readonly received: WsInbound[];
  refusal: WsRefusal | undefined;
}

let http: Server | undefined;
let ws: SocketIoProvider | undefined;
const clients: ClientSocket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.disconnect();
  }
  await ws?.close();
  ws = undefined;
  const server = http;
  http = undefined;
  if (server !== undefined) {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
  }
  provider.$testClear('ws');
});

/**
 * Starts a provider on a bare `node:http` server that hands on the upgrades of a path and the raw
 * requests of a prefix, as the HTTP server provider does; resolves with its origin.
 */
async function serve(
  socketIo: SocketIoOptions,
  options: { readonly allowedOrigins?: readonly string[]; readonly maxPayloadBytes?: number } = {},
): Promise<{ readonly origin: string; readonly seen: Seen }> {
  const upgrades: HttpUpgrade[] = [];
  const raws: WsRawPath[] = [];
  const source: WsUpgradeSource = {
    addUpgrade: (upgrade) => {
      upgrades.push(upgrade);
    },
    addRawPath: (raw) => {
      raws.push(raw);
    },
  };
  const pathOf = (request: IncomingMessage): string =>
    new URL(request.url ?? '/', 'http://localhost').pathname;
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = pathOf(request);
    const raw = raws.find((i) => path === i.path || path.startsWith(`${i.path}/`));
    if (raw === undefined) {
      response.writeHead(404).end();
      return;
    }
    void raw.handle(request, response);
  });
  server.on('upgrade', (request, socket, head) => {
    const upgrade = upgrades.find((i) => i.path === pathOf(request));
    if (upgrade === undefined) {
      socket.destroy();
      return;
    }
    upgrade.handle(request, socket, head);
  });
  http = server;
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const seen: Seen = { authorized: [], opened: [], sockets: [], received: [], refusal: undefined };
  const sessions: WsSessions = {
    authorize: (handshake) => {
      seen.authorized.push(handshake);
      return Promise.resolve(seen.refusal);
    },
    open: (socket, handshake) => {
      seen.sockets.push(socket);
      seen.opened.push(handshake);
      return {
        receive: (message) => {
          seen.received.push(message);
          message.answer?.({ data: { echo: message.data } });
        },
        closed: () => undefined,
      };
    },
  };
  ws = SocketIoProvider.create().socketIo(socketIo).ws(options).attach();
  provider.$testClear('ws');
  ws.start(source, PATH, sessions);
  return { origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, seen };
}

/** Opens a connection of the long polling by hand: the session id of its handshake. */
async function handshake(origin: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${origin}${PATH}/?EIO=4&transport=polling`, { headers });
}

async function sidOf(opened: Response): Promise<string> {
  // An Engine.IO open packet: `0{"sid":"...",...}`.
  return (JSON.parse((await opened.text()).slice(1)) as { sid: string }).sid;
}

describe('socket.io long polling', () => {
  test('[websocket-t212] a client on long polling alone connects, asks, is answered and is sent to', async () => {
    const { origin, seen } = await serve({ transports: ['polling', 'websocket'] });
    assert.equal(ws?.hasPolling, true);
    const client = await connectOver(['polling'], `${origin}${PATH}?room=a`, { 'x-team': 'blue' });
    testMatch.same(await client.request('orders.one', { orderId: 7 }), {
      data: { echo: { orderId: 7 } },
    });
    const pushed = client.next('news');
    seen.sockets[0]?.send('news', { title: 'hello' });
    testMatch.same(await pushed, { title: 'hello' });
    // The handshake is that of the request that opened the connection, as for an upgrade.
    testMatch.like(seen.opened, [
      { path: `${PATH}/`, query: { room: 'a' }, headers: { 'x-team': 'blue' }, peer: '127.0.0.1' },
    ]);
    client.close();
    await client.closed;
  });

  test('[websocket-t213] the security of the connect handlers runs once, on the request that opens the connection; a refusal is its HTTP answer', async () => {
    const { origin, seen } = await serve({ transports: ['polling'] });
    seen.refusal = {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer realm="orders"' },
      body: { name: 'leyyo.security.UnauthenticatedError', message: 'Sign in' } as never,
    };
    const refused = await handshake(origin);
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get('www-authenticate'), 'Bearer realm="orders"');
    testMatch.like(await refused.json(), { name: 'leyyo.security.UnauthenticatedError' });
    assert.equal(seen.opened.length, 0);
    seen.refusal = undefined;
    const client = await connectOver(['polling'], `${origin}${PATH}`, {
      authorization: 'Bearer t',
    });
    await client.request('orders.one', 1);
    await client.request('orders.one', 2);
    // One refused and one passed handshake; the polls and posts of the open connection ask no more.
    assert.equal(seen.authorized.length, 2);
    assert.equal(seen.authorized[1]?.headers['authorization'], 'Bearer t');
    client.close();
    await client.closed;
  });

  test('[websocket-t214] every request of the long polling passes the origin check; an allowed browser origin gets its CORS headers and preflight', async () => {
    const { origin, seen } = await serve({ transports: ['polling'] }, { allowedOrigins: [APP] });
    const foreign = await handshake(origin, { origin: 'https://evil.test' });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.headers.get('access-control-allow-origin'), null);
    assert.equal(seen.authorized.length, 0);
    const opened = await handshake(origin, { origin: APP });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get('access-control-allow-origin'), APP);
    assert.equal(opened.headers.get('access-control-allow-credentials'), 'true');
    assert.match(opened.headers.get('vary') ?? '', /origin/i);
    const sid = await sidOf(opened);
    // The session id of an open connection does not carry another origin in.
    const stolen = await fetch(`${origin}${PATH}/?EIO=4&transport=polling&sid=${sid}`, {
      headers: { origin: 'https://evil.test' },
    });
    assert.equal(stolen.status, 403);
    const preflight = await fetch(`${origin}${PATH}/?EIO=4&transport=polling`, {
      method: 'OPTIONS',
      headers: {
        origin: APP,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), APP);
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST');
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'authorization');
    // A client that is not a browser (no Origin) connects, as on the upgrade.
    assert.equal((await handshake(origin)).status, 200);
  });

  test('[websocket-t215] a connection opened on long polling upgrades to websocket without a second authorization', async () => {
    const { origin, seen } = await serve({ transports: ['polling', 'websocket'] });
    const client = io(origin, {
      path: PATH,
      transports: ['polling', 'websocket'],
      reconnection: false,
      forceNew: true,
    });
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });
    await vi.waitFor(() => {
      assert.equal(client.io.engine.transport.name, 'websocket');
    });
    testMatch.same(await client.emitWithAck('orders.one', 3), { data: { echo: 3 } });
    // Only the request that opened the connection was authorized: the upgrade carries its
    // session id, which Socket.IO checks.
    assert.equal(seen.authorized.length, 1);
    assert.equal(seen.authorized[0]?.query['sid'], undefined);
    assert.equal(seen.opened.length, 1);
    // An upgrade with a session id nobody holds is authorized as a new connection (then refused
    // by Socket.IO itself).
    const unknown = io(origin, {
      path: PATH,
      transports: ['websocket'],
      query: { sid: 'nobody' },
      reconnection: false,
      forceNew: true,
    });
    clients.push(unknown);
    await new Promise<void>((resolve) => {
      unknown.once('connect_error', () => {
        resolve();
      });
    });
    assert.equal(seen.authorized.length, 2);
    assert.equal(seen.opened.length, 1);
  });

  test('[websocket-t216] a body past maxPayloadBytes is refused with 413 on long polling too', async () => {
    const { origin } = await serve({ transports: ['polling'] }, { maxPayloadBytes: 1_000 });
    const sid = await sidOf(await handshake(origin));
    const posted = await fetch(`${origin}${PATH}/?EIO=4&transport=polling&sid=${sid}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: `42["orders.one","${'x'.repeat(2_000)}"]`,
    });
    assert.equal(posted.status, 413);
  });

  test('[websocket-t217] on long polling the messages no poll has taken count against maxBufferedBytes', () => {
    const slow = SocketIoProvider.create()
      .socketIo({ transports: ['polling'] })
      .ws({ maxBufferedBytes: 100 })
      .attach();
    provider.$testClear('ws');
    const emitted: string[] = [];
    let disconnects = 0;
    let drain: (() => void) | undefined;
    const socket = {
      request: { headers: {}, url: '/ws', socket: { writableLength: 0 } },
      conn: {
        transport: { name: 'polling' },
        on: (_event: string, listener: () => void) => {
          drain = listener;
        },
      },
      emit: (type: string) => {
        emitted.push(type);
      },
      disconnect: () => {
        disconnects += 1;
      },
      onAny: () => undefined,
      on: () => undefined,
    };
    let transport: WsSocket | undefined;
    const sessions = {
      open: (given: WsSocket) => {
        transport = given;
        return { receive: () => undefined, closed: () => undefined };
      },
    };
    (slow as unknown as { _accept(socket: unknown, sessions: unknown): void })._accept(
      socket,
      sessions,
    );
    transport?.send('first', 'x'.repeat(60));
    transport?.send('second', 'x'.repeat(60));
    // A poll took them: the count starts again.
    drain?.();
    transport?.send('third', 'x'.repeat(60));
    transport?.send('fourth', 'x'.repeat(60));
    assert.equal(disconnects, 0);
    // No poll since: the next one is past the bound.
    transport?.send('fifth', 1);
    testMatch.same(emitted, ['first', 'second', 'third', 'fourth']);
    assert.equal(disconnects, 1);
  });

  test('[websocket-t218] long polling is asked for by name, and refused at start where no raw requests are handed on', async () => {
    assert.throws(
      () =>
        SocketIoProvider.create()
          .socketIo({ transports: ['webtransport'] })
          .attach(),
      testMatch.error({ code: 'leyyo.websocket.socket-io.invalid-transports' }),
    );
    assert.throws(
      () => SocketIoProvider.create().socketIo({ transports: [] }).attach(),
      testMatch.error({ code: 'leyyo.websocket.socket-io.invalid-transports' }),
    );
    const polling = SocketIoProvider.create()
      .socketIo({ transports: ['polling'] })
      .attach();
    provider.$testClear('ws');
    const sessions: WsSessions = {
      authorize: () => Promise.resolve(undefined),
      open: () => ({ receive: () => undefined, closed: () => undefined }),
    };
    assert.throws(
      () => {
        polling.start({ addUpgrade: () => undefined }, PATH, sessions);
      },
      testMatch.error({ code: 'leyyo.websocket.socket-io.polling-unsupported' }),
    );
    // Without the option only the websocket transport runs: a polling handshake is not served.
    const { origin } = await serve({});
    assert.equal(ws?.hasPolling, false);
    assert.equal((await handshake(origin)).status, 404);
  });
});
