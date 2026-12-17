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
import { Authenticate, CredentialsInvalidError, PlainSecurityProvider } from '@leyyo/security';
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

/** Opens a client whose upgrade must be refused: the status and headers of the HTTP answer. */
function refusalOf(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const socket = new WebSocket(url, { headers });
  return new Promise((resolve, reject) => {
    socket.once('unexpected-response', (_request, response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body });
      });
    });
    socket.once('open', () => {
      socket.close();
      reject(new Error('the upgrade was accepted'));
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
            challenge: () => 'ApiKey realm="ws"',
            verify: (credential, ctx) => {
              if (credential !== 'good') {
                return Promise.reject(new CredentialsInvalidError());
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

  test('[websocket-t198] a connection without a credential is refused before its connect handler runs; one with a good key stays', async () => {
    assert.equal((await refusalOf(url, {})).status, 401);
    assert.deepEqual(connected, []);
    assert.equal(await outcomeOf(url, { 'Api-Key': 'good' }), 'open');
    assert.deepEqual(connected, ['u-1']);
  });

  test('[websocket-t205] credentials that do not pass refuse the upgrade with 401 and its challenge, before any connect handler runs', async () => {
    connected.length = 0;
    const refused = await refusalOf(url, { 'Api-Key': 'bad' });
    assert.equal(refused.status, 401);
    assert.equal(refused.headers['www-authenticate'], 'ApiKey realm="ws"');
    assert.match(refused.body, /"name"/);
    assert.deepEqual(connected, []);
    // A token in the query is never read: the upgrade is refused just the same.
    assert.equal((await refusalOf(`${url}?api-key=good`, {})).status, 401);
    assert.equal(await outcomeOf(url, { 'Api-Key': 'good' }), 'open');
    assert.deepEqual(connected, ['u-1']);
  });
});
