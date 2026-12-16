import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { Output, provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnMessage, WsController, wsErrorFilters, wsServer } from '@leyyo/websocket';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

@WsController()
class EchoSocket {
  @OnMessage('echo')
  @Output('string')
  echo(): string {
    return 'echo';
  }
}

/** Opens a raw client and gives it with a reader of its next frame. */
async function open(
  url: string,
  autoPong = true,
): Promise<{ socket: WebSocket; frame: () => Promise<unknown> }> {
  const socket = new WebSocket(url, { autoPong });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const frame = (): Promise<unknown> =>
    new Promise((resolve) => {
      socket.once('message', (raw) => {
        resolve(JSON.parse((raw as Buffer).toString('utf8')));
      });
    });
  return { socket, frame };
}

describe('ws frames', () => {
  let url = '';

  beforeAll(async () => {
    const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    // `path` and `clientTracking` are Leyyo's; they are overridden with a warning, so the
    // heartbeat of websocket-t92 still finds its clients.
    WsLibProvider.create()
      .wsLib({ path: '/other', clientTracking: false })
      .ws({ pingIntervalMs: 50 })
      .attach();
    httpServer.mount({ controllers: [] });
    wsServer.mount({ controllers: [EchoSocket] });
    const address = await http.listen();
    url = `ws://127.0.0.1:${String(address.port)}/ws`;
  });

  afterAll(async () => {
    await wsServer.close();
    wsServer.$testReset();
    await httpServer.close();
    httpServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  test('[websocket-t91] a frame that is not a message is answered with InvalidMessageError', async () => {
    const { socket, frame } = await open(url);
    for (const bad of ['not json', '[1]', '{"id":1}', '{"type":"echo","id":{}}']) {
      const next = frame();
      socket.send(bad);
      testMatch.like(await next, {
        type: 'error',
        data: { name: 'leyyo.websocket.InvalidMessageError' },
      });
    }
    const binary = frame();
    socket.send(Buffer.from('{"type":"echo"}'));
    testMatch.like(await binary, {
      type: 'error',
      data: { name: 'leyyo.websocket.InvalidMessageError' },
    });
    const answer = frame();
    socket.send(JSON.stringify({ type: 'echo', id: 1 }));
    testMatch.same(await answer, { type: 'echo', replyTo: 1, data: 'echo' });
    socket.close();
  });

  test('[websocket-t203] an error filter changes the answer of an error class (websocket-14)', async () => {
    const seen: string[] = [];
    wsErrorFilters.add(() => {
      throw new TypeError('a broken filter is skipped');
    });
    wsErrorFilters.add(({ error, body, type }) => {
      seen.push(`${error.name}:${type}`);
      return body.name === 'leyyo.websocket.MessageNotFoundError'
        ? { ...body, message: 'No such message' }
        : undefined;
    });
    try {
      const { socket, frame } = await open(url);
      const next = frame();
      socket.send(JSON.stringify({ type: 'nobody.listens', id: 7 }));
      const answer = await next;
      testMatch.like(answer, { type: 'error', replyTo: 7, data: { message: 'No such message' } });
      const echo = frame();
      socket.send(JSON.stringify({ type: 'echo', id: 8 }));
      testMatch.same(await echo, { type: 'echo', replyTo: 8, data: 'echo' });
      testMatch.same(seen, ['MessageNotFoundError:nobody.listens']);
      socket.close();
    } finally {
      wsErrorFilters.$testReset();
    }
  });

  test('[websocket-t92] the heartbeat closes a client that stops answering pings', async () => {
    const { socket } = await open(url, false);
    const code = await new Promise<number>((resolve) => {
      socket.once('close', resolve);
    });
    assert.equal(code, 1006);
  });
});
