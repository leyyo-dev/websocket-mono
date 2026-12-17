import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { provider } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import type { HttpUpgrade } from '@leyyo/server';
import type { WsHandshake, WsSession, WsUpgradeSource } from '@leyyo/websocket';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

let server: Server | undefined;
let ws: WsLibProvider | undefined;

afterEach(async () => {
  await ws?.close();
  ws = undefined;
  await new Promise<void>((resolve) => {
    if (server === undefined) {
      resolve();
      return;
    }
    server.close(() => {
      resolve();
    });
    server.closeAllConnections();
  });
  server = undefined;
  provider.$testClear('ws');
});

describe('upgrade source', () => {
  test('[websocket-t179] a provider starts on any upgrade source, not only an HTTP server provider', async () => {
    // A source of its own: a bare node:http server that hands the upgrades of a path on.
    const upgrades: HttpUpgrade[] = [];
    const source: WsUpgradeSource = {
      addUpgrade: (upgrade) => {
        upgrades.push(upgrade);
      },
    };
    server = createServer();
    server.on('upgrade', (request, socket, head) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      const upgrade = upgrades.find((u) => u.path === path);
      if (upgrade === undefined) {
        socket.destroy();
        return;
      }
      upgrade.handle(request, socket, head);
    });
    await new Promise<void>((resolve) => {
      server?.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address() as AddressInfo;
    ws = WsLibProvider.create().attach();
    const handshakes: WsHandshake[] = [];
    const received: unknown[] = [];
    ws.start(source, '/edge/ws', {
      authorize: () => Promise.resolve(undefined),
      open: (_socket, handshake): WsSession => {
        handshakes.push(handshake);
        return {
          receive: (message) => {
            received.push(message.data);
          },
          closed: () => undefined,
        };
      },
    });
    testMatch.same(
      upgrades.map((u) => u.path),
      ['/edge/ws'],
    );
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/edge/ws?room=a`, {
      headers: { 'X-Tenant': 't1' },
    });
    await new Promise<void>((resolve, reject) => {
      client.once('open', resolve);
      client.once('error', reject);
    });
    client.send(JSON.stringify({ type: 'orders.create', data: { sku: 'a' } }));
    const closed = new Promise<void>((resolve) => {
      client.once('close', () => {
        resolve();
      });
    });
    for (let i = 0; i < 50 && received.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    client.close();
    await closed;
    testMatch.like(handshakes, [
      { path: '/edge/ws', query: { room: 'a' }, headers: { 'x-tenant': 't1' }, peer: '127.0.0.1' },
    ]);
    testMatch.same(received, [{ sku: 'a' }]);
    assert.equal(handshakes[0]?.ip, '127.0.0.1');
  });
});
