import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Field, Input, Output, provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnMessage, WsController, wsServer } from '@leyyo/websocket';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { connectOver } from './client.ts';

const APP = 'https://app.test';

class WordDto {
  @Field('leyyo.core.PlainText')
  word!: string;
}

@WsController()
class PollingSocket {
  @OnMessage('words.echo')
  @Input(WordDto)
  @Output(WordDto)
  echo(input: WordDto): WordDto {
    return input;
  }
}

let url = '';

// The whole stack: the HTTP server provider hands the raw requests of the ws path on
// (`addRawPath` of `@leyyo/server`), the ws server mounts the handlers.
beforeAll(async () => {
  const http = NodeHttpProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'polling' })
    .attach();
  SocketIoProvider.create()
    .socketIo({ transports: ['polling', 'websocket'] })
    .ws({ path: '/ws', allowedOrigins: [APP] })
    .attach();
  httpServer.mount({ controllers: [] });
  wsServer.mount({ controllers: [PollingSocket] });
  const address = await http.listen();
  url = `ws://127.0.0.1:${String(address.port)}/polling/ws`;
});

afterAll(async () => {
  await wsServer.close();
  wsServer.$testReset();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('socket.io long polling on the http server provider', () => {
  test('[websocket-t219] a client on long polling alone reaches the handlers through the HTTP server, behind the origin check; the routes keep their 404', async () => {
    const client = await connectOver(['polling'], url, { origin: APP });
    testMatch.same(await client.request('words.echo', { word: 'hello' }), {
      data: { word: 'hello' },
    });
    const pushed = client.next('news');
    await wsServer.broadcast('news', { n: 1 });
    testMatch.same(await pushed, { n: 1 });
    client.close();
    await client.closed;
    await assert.rejects(connectOver(['polling'], url, { origin: 'https://evil.test' }));
    // Only the ws path is taken: its neighbours are the server's own.
    const origin = url.replace('ws://', 'http://').replace('/polling/ws', '');
    const other = await fetch(`${origin}/polling/wsx/?EIO=4&transport=polling`);
    assert.equal(other.status, 404);
    testMatch.like(await other.json(), { name: 'leyyo.http.RouteNotFoundError' });
  });
});
