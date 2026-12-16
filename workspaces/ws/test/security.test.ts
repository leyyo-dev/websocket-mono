import { connect } from 'node:net';
import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { defineAslRules, NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import {
  OnConnect,
  OnMessage,
  WS_CONNECTION,
  WsController,
  wsServer,
  type WsOptions,
} from '@leyyo/websocket';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

/** A propagated field, as a service declares one. */
const callTenant = defineAslRules<{ tenantId: string }>('test.websocket.Tenant', {
  tenantId: { type: 'leyyo.core.PlainText', propagate: true, maxLength: 64 },
});

/** A promise the test opens by hand. */
interface Gate {
  readonly wait: Promise<void>;
  open(): void;
}

function gateOf(): Gate {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

let connectGate = gateOf();
let connectEntered = gateOf();
let holdGate = gateOf();
let joinGate = gateOf();
let joined: boolean | undefined;

@WsController()
class GuardedSocket {
  @OnConnect()
  @NoInput()
  async joined(_input: undefined, ctx: HandlerContext): Promise<void> {
    const connection = ctx.get(WS_CONNECTION);
    if (connection.handshake.query['user'] === 'slow') {
      connectEntered.open();
      await connectGate.wait;
    }
  }

  @OnMessage('tenant.read')
  @Output('string | null')
  tenant(): string | null {
    return callTenant.tenantId ?? null;
  }

  @OnMessage('hold')
  @Output('string')
  async hold(): Promise<string> {
    await holdGate.wait;
    return 'held';
  }

  @OnMessage('join.later')
  @NoInput()
  @Output('boolean')
  async later(_input: undefined, ctx: HandlerContext): Promise<boolean> {
    const connection = ctx.get(WS_CONNECTION);
    await joinGate.wait;
    connection.join('late');
    joined = connection.rooms.has('late');
    return joined;
  }
}

/** A raw client: its frames, in order, and its close code. */
async function open(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ socket: WebSocket; frames: unknown[]; closed: Promise<number> }> {
  const socket = new WebSocket(url, { headers });
  const frames: unknown[] = [];
  socket.on('message', (raw) => {
    frames.push(JSON.parse((raw as Buffer).toString('utf8')));
  });
  const closed = new Promise<number>((resolve) => {
    socket.once('close', resolve);
  });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return { socket, frames, closed };
}

/** Starts the servers with these ws options; gives the URL and the port. */
async function serve(ws: WsOptions): Promise<{ url: string; port: number }> {
  const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
  WsLibProvider.create().ws(ws).attach();
  httpServer.mount({ controllers: [] });
  wsServer.mount({ controllers: [GuardedSocket] });
  const address = await http.listen();
  return { url: `ws://127.0.0.1:${String(address.port)}/ws`, port: address.port };
}

async function stop(): Promise<void> {
  await wsServer.close();
  wsServer.$testReset();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
}

/** Asks a message and waits for its answer. */
function ask(socket: WebSocket, type: string): Promise<unknown> {
  const id = `${type}-${String(Math.random())}`;
  return new Promise((resolve) => {
    const take = (raw: Buffer): void => {
      const frame = JSON.parse(raw.toString('utf8')) as { replyTo?: string; data: unknown };
      if (frame.replyTo === id) {
        socket.off('message', take);
        resolve(frame.data);
      }
    };
    socket.on('message', take);
    socket.send(JSON.stringify({ type, id }));
  });
}

/**
 * Sends an upgrade by hand and resets the connection (TCP RST) as soon as the server answers, as
 * a client that goes away does; resolves once the socket closed.
 */
function resetUpgrade(port: number, path: string, headers: string): Promise<void> {
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => undefined);
  socket.once('data', () => {
    socket.resetAndDestroy();
  });
  const closed = new Promise<void>((resolve) => {
    socket.once('close', () => {
      resolve();
    });
  });
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nConnection: Upgrade\r\n` +
      'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
      `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${headers}\r\n`,
  );
  return closed;
}

describe('connection guards', () => {
  let url = '';
  let port = 0;

  beforeAll(async () => {
    ({ url, port } = await serve({ maxPayloadBytes: 256, maxMessagesInFlight: 2 }));
  });

  afterAll(stop);

  test('[websocket-t93] a frame larger than the limit closes the connection (1009); the process goes on', async () => {
    const { socket, closed } = await open(url);
    socket.send('x'.repeat(1024));
    assert.equal(await closed, 1009);
    const next = await open(url);
    assert.equal(await ask(next.socket, 'tenant.read'), null);
    next.socket.close();
  });

  test('[websocket-t94] without allowedOrigins only a browser of the same origin connects', async () => {
    await assert.rejects(open(url, { origin: 'https://evil.test' }));
    await assert.rejects(open(url, { origin: `http://localhost:${String(port)}` }));
    const same = await open(url, { origin: `http://127.0.0.1:${String(port)}` });
    same.socket.close();
    const noBrowser = await open(url);
    noBrowser.socket.close();
  });

  test('[websocket-t95] broadcasts and sends reach a connection only after its connect handlers passed', async () => {
    connectGate = gateOf();
    connectEntered = gateOf();
    const client = await open(`${url}?user=slow`);
    await connectEntered.wait;
    await wsServer.broadcast('early', 1);
    connectGate.open();
    assert.equal(await ask(client.socket, 'tenant.read'), null);
    await wsServer.broadcast('late', 2);
    const unasked = (): unknown[] =>
      client.frames.filter((f) => (f as { type: string }).type !== 'tenant.read');
    await vi.waitFor(() => {
      testMatch.same(unasked(), [{ type: 'late', data: 2 }]);
    });
    client.socket.close();
  });

  test('[websocket-t96] a connection that closed never joins a room again', async () => {
    joinGate = gateOf();
    joined = undefined;
    // The connections of the tests before have closed on the server too.
    await vi.waitFor(() => {
      assert.equal(wsServer.size, 0);
    });
    const client = await open(url);
    await vi.waitFor(() => {
      assert.equal(wsServer.size, 1);
    });
    client.socket.send(JSON.stringify({ type: 'join.later' }));
    client.socket.close();
    await client.closed;
    await vi.waitFor(() => {
      assert.equal(wsServer.size, 0);
    });
    joinGate.open();
    await vi.waitFor(() => {
      assert.equal(joined, false);
    });
  });

  test('[websocket-t97] more messages in flight than the limit close the connection (1008)', async () => {
    holdGate = gateOf();
    const client = await open(url);
    for (let index = 0; index < 3; index += 1) {
      client.socket.send(JSON.stringify({ type: 'hold' }));
    }
    assert.equal(await client.closed, 1008);
    holdGate.open();
  });

  test("[websocket-t98] the upgrade's baggage header is not read by default", async () => {
    const client = await open(url, { baggage: 'test.websocket.Tenant.tenantId=%22t-3%22' });
    assert.equal(await ask(client.socket, 'tenant.read'), null);
    client.socket.close();
  });

  test('[websocket-t99] a refused origin that resets the connection never ends the process', async () => {
    for (let index = 0; index < 5; index += 1) {
      await resetUpgrade(port, '/ws', 'Origin: https://evil.test\r\n');
    }
    // Time for the server to see the resets.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const next = await open(url);
    assert.equal(await ask(next.socket, 'tenant.read'), null);
    next.socket.close();
  });
});

describe('trusted baggage', () => {
  let url = '';

  beforeAll(async () => {
    ({ url } = await serve({ isBaggageTrusted: true }));
  });

  afterAll(stop);

  test("[websocket-t100] with isBaggageTrusted the upgrade's baggage sets the connection's fields", async () => {
    const client = await open(url, { baggage: 'test.websocket.Tenant.tenantId=%22t-3%22' });
    assert.equal(await ask(client.socket, 'tenant.read'), 't-3');
    client.socket.close();
  });
});

describe('slow clients and shutdown', () => {
  let url = '';
  let port = 0;

  beforeAll(async () => {
    ({ url, port } = await serve({ maxBufferedBytes: 262_144, closeTimeoutMs: 200 }));
  });

  afterAll(stop);

  test('[websocket-t101] a client that reads slower than it is sent to is closed (1013), not buffered without end', async () => {
    const client = await open(url);
    await vi.waitFor(() => {
      assert.equal(wsServer.size, 1);
    });
    client.socket.pause();
    const chunk = 'x'.repeat(65_536);
    for (let index = 0; index < 200; index += 1) {
      await wsServer.broadcast('bulk', chunk);
    }
    client.socket.resume();
    assert.equal(await client.closed, 1013);
    assert.ok(client.frames.length < 200);
  });

  // The last test: it closes the server.
  test('[websocket-t102] shutdown closes a connection with 1001 and cuts one that never answers it', async () => {
    const socket = connect(port, '127.0.0.1');
    let received = '';
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      received += chunk;
    });
    socket.on('error', () => undefined);
    const ended = new Promise<void>((resolve) => {
      socket.once('close', () => {
        resolve();
      });
    });
    // A handshake by hand; the client never sends a frame, not even the answer to a close.
    socket.write(
      `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${String(port)}\r\nConnection: Upgrade\r\n` +
        'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
    // The answer to its own handshake, not only a connection of a test before it.
    await vi.waitFor(() => {
      assert.ok(received.startsWith('HTTP/1.1 101 '));
    });
    const startedAt = Date.now();
    await wsServer.close();
    assert.ok(Date.now() - startedAt < 5_000);
    await ended;
    assert.ok(received.includes('\u0003\u00e9going away'));
  });
});

describe('message rate', () => {
  let url = '';

  beforeAll(async () => {
    ({ url } = await serve({ messageRate: { limit: 3, windowMs: 60_000 } }));
  });

  afterAll(stop);

  test('[websocket-t201] more messages in a window than the rate closes the connection (1008) (websocket-13)', async () => {
    const client = await open(url);
    for (let index = 0; index < 3; index += 1) {
      assert.equal(await ask(client.socket, 'tenant.read'), null);
    }
    client.socket.send(JSON.stringify({ type: 'tenant.read' }));
    assert.equal(await client.closed, 1008);
    // Another connection has a window of its own.
    const next = await open(url);
    assert.equal(await ask(next.socket, 'tenant.read'), null);
    next.socket.close();
  });

  test('[websocket-t202] a rate that is not whole numbers of 1 or more is a developer error', () => {
    assert.throws(
      () =>
        WsLibProvider.create('bad-rate')
          .ws({ messageRate: { limit: 0, windowMs: 1_000 } })
          .attach(),
      testMatch.error({ code: 'leyyo.websocket.invalid-message-rate' }),
    );
  });
});
