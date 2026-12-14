// `@Authenticate` of `@leyyo/security` right on an `@OnConnect` handler, over a real socket
// (common-1392): the upgrade request is the call's request, so a scheme reads its headers.
import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  AUTH_CLAIMS,
  CALL_REQUEST,
  NoInput,
  Output,
  provider,
  type HandlerContext,
} from '@leyyo/core';
import { Authenticate, PlainSecurityProvider } from '@leyyo/security';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnConnect, OnMessage, WsController, wsServer } from '@leyyo/websocket';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

/** The users whose connect handler ran. */
const connected: string[] = [];

@WsController()
class SignedSocket {
  @OnConnect()
  @Authenticate()
  @NoInput()
  joined(_input: undefined, ctx: HandlerContext): void {
    connected.push(String(ctx.find(AUTH_CLAIMS)?.['sub']));
  }

  @OnMessage('probe.read')
  @Output('string')
  ping(): string {
    return 'pong';
  }
}

/** Opens a client and gives the code it closed with, or `open` when it stayed open. */
function outcomeOf(url: string, headers: Record<string, string>): Promise<number | 'open'> {
  const socket = new WebSocket(url, { headers });
  return new Promise((resolve) => {
    socket.once('close', (code: number) => {
      resolve(code);
    });
    socket.once('message', () => {
      resolve('open');
      socket.close();
    });
    socket.once('open', () => {
      socket.send(JSON.stringify({ type: 'probe.read', id: 'p-1' }));
    });
  });
}

describe('@Authenticate on @OnConnect', () => {
  let url = '';

  beforeAll(async () => {
    PlainSecurityProvider.create()
      .security({
        defaultSchemes: ['key'],
        schemes: {
          key: {
            extract: (ctx) => ctx.find(CALL_REQUEST)?.headers['api-key'],
            verify: (credential, ctx) => {
              if (credential !== 'good') {
                return Promise.reject(new Error('refused'));
              }
              ctx.set(AUTH_CLAIMS, { sub: 'u-1' });
              return undefined;
            },
          },
        },
      })
      .attach();
    const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    WsLibProvider.create().ws({}).attach();
    httpServer.mount({ controllers: [] });
    wsServer.mount({ controllers: [SignedSocket] });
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
    provider.$testClear('security');
  });

  test('[websocket-t198] a connection without a credential is closed before its connect handler runs; one with a good key stays', async () => {
    const refused = await outcomeOf(url, {});
    assert.notEqual(refused, 'open');
    assert.deepEqual(connected, []);
    assert.equal(await outcomeOf(url, { 'Api-Key': 'good' }), 'open');
    assert.deepEqual(connected, ['u-1']);
  });
});
