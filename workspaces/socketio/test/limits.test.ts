import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { WsController, wsServer } from '@leyyo/websocket';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { connect } from './client.ts';

@WsController()
class QuietSocket {}

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
});

describe('the limits of the open connections', () => {
  test('[websocket-t254] an upgrade beyond maxConnections is refused by Socket.IO too', async () => {
    const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    SocketIoProvider.create().ws({ maxConnections: 1, closeTimeoutMs: 100 }).attach();
    httpServer.mount({ controllers: [] });
    wsServer.mount({ controllers: [QuietSocket] });
    const url = `ws://127.0.0.1:${String((await http.listen()).port)}/ws`;
    const first = await connect(url, {});
    onTestFinished(() => {
      first.close();
    });
    assert.equal(wsServer.size, 1);
    await assert.rejects(connect(url, {}));
    assert.equal(wsServer.size, 1);
  });
});
