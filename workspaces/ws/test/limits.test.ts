import { connect, type Socket } from 'node:net';
import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnMessage, WsController, wsServer, type WsOptions } from '@leyyo/websocket';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

let handled = 0;

@WsController()
class CountSocket {
  @OnMessage('count.up')
  up(): void {
    handled += 1;
  }
}

/** Starts the servers with these ws options; gives the port. */
async function serve(ws: WsOptions): Promise<number> {
  handled = 0;
  const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
  WsLibProvider.create().ws(ws).attach();
  httpServer.mount({ controllers: [] });
  wsServer.mount({ controllers: [CountSocket] });
  return (await http.listen()).port;
}

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

/** How an upgrade ended: `open`, or the status it was refused with. */
function outcomeOf(socket: WebSocket): Promise<string | number | undefined> {
  return new Promise((resolve) => {
    socket.once('open', () => {
      resolve('open');
    });
    socket.once('unexpected-response', (_request, response) => {
      resolve(response.statusCode);
      response.destroy();
    });
    socket.on('error', () => undefined);
  });
}

/** A text frame of a client (masked with zeros), as the wire has it. */
function frameOf(text: string): Buffer {
  const data = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, 0x80 | data.length, 0, 0, 0, 0]), data]);
}

/** A client that upgrades and never answers a close, so its socket stays open. */
async function rudeClient(port: number): Promise<Socket> {
  const socket = connect(port, '127.0.0.1');
  onTestFinished(() => {
    socket.destroy();
  });
  socket.on('error', () => undefined);
  let text = '';
  socket.on('data', (d) => {
    text += d.toString('latin1');
  });
  socket.write(
    'GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
  );
  await testTool.until(() => text.includes('\r\n\r\n'));
  assert.match(text, /^HTTP\/1\.1 101 /);
  return socket;
}

describe('limits on a real port', () => {
  test('[websocket-t252] an address beyond maxConnectionsPerPeer is refused with 429 at the upgrade', async () => {
    const port = await serve({ maxConnectionsPerPeer: 2, closeTimeoutMs: 100 });
    const open = (): WebSocket => new WebSocket(`ws://127.0.0.1:${String(port)}/ws`);
    const sockets = [open(), open()];
    testMatch.same(await Promise.all(sockets.map((s) => outcomeOf(s))), ['open', 'open']);
    assert.equal(await outcomeOf(open()), 429);
    sockets[0]?.close();
    await testTool.until(() => wsServer.size === 1);
    assert.equal(await outcomeOf(open()), 'open');
  });

  test('[websocket-t253] a client that ignores its close gets no message handled any more', async () => {
    const port = await serve({ messageRate: { limit: 2, windowMs: 50 }, closeTimeoutMs: 100 });
    const socket = await rudeClient(port);
    const up = frameOf(JSON.stringify({ type: 'count.up' }));
    socket.write(Buffer.concat([up, up, up]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = handled;
    assert.equal(wsServer.size, 1);
    socket.write(up);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(handled, before);
  });
});
