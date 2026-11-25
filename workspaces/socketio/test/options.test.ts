import { afterAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { provider } from '@leyyo/core';
import { SocketIoProvider } from '@leyyo/websocket-socketio';

afterAll(() => {
  provider.$testClear('ws');
});

describe('socket.io options', () => {
  test('[websocket-t106] the owned path and cors are overridden: they never reach Socket.IO', () => {
    const socketIo = SocketIoProvider.create()
      .socketIo({ path: '/other', cors: { origin: '*' }, connectTimeout: 1000 })
      .attach();
    const options = socketIo.native._opts;
    assert.equal(options.path, undefined);
    assert.equal(options.cors, undefined);
    assert.equal(socketIo.native.path(), '/socket.io');
    // Options Leyyo does not own pass as they are.
    assert.equal(options.connectTimeout, 1000);
  });
});
