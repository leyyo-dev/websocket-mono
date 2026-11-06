import { NodeHttpProvider } from '@leyyo/server-node';
import type { WsAnswer } from '@leyyo/websocket';
import { wsSuite, type SuiteClient } from '@leyyo/websocket/testing';
import { WebSocket, WsLibProvider } from '@leyyo/websocket-ws';

/** A client of the JSON frames of the ws provider. */
function connect(url: string, headers: Readonly<Record<string, string>>): Promise<SuiteClient> {
  const socket = new WebSocket(url, { headers });
  const waiting = new Map<string, (answer: WsAnswer) => void>();
  const listeners: { type: string; take: (data: unknown) => void }[] = [];
  let next = 0;
  const closed = new Promise<number>((resolve) => {
    socket.on('close', (code) => {
      resolve(code);
    });
  });
  socket.on('message', (raw) => {
    const frame = JSON.parse((raw as Buffer).toString('utf8')) as {
      type: string;
      replyTo?: string;
      data: unknown;
    };
    if (frame.replyTo !== undefined) {
      waiting.get(frame.replyTo)?.(
        frame.type === 'error' ? ({ error: frame.data } as WsAnswer) : { data: frame.data },
      );
      waiting.delete(frame.replyTo);
      return;
    }
    const index = listeners.findIndex((l) => l.type === frame.type);
    if (index >= 0) {
      listeners.splice(index, 1)[0]?.take(frame.data);
    }
  });
  const client: SuiteClient = {
    request: (type, data) => {
      next += 1;
      const id = String(next);
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ type, id, data }));
      });
    },
    emit: (type, data) => {
      socket.send(JSON.stringify({ type, data }));
    },
    next: (type) =>
      new Promise((resolve) => {
        listeners.push({ type, take: resolve });
      }),
    closed,
    hasCloseCodes: true,
    close: () => {
      socket.close();
    },
  };
  return new Promise((resolve, reject) => {
    socket.once('open', () => {
      resolve(client);
    });
    socket.once('error', reject);
  });
}

wsSuite(
  1,
  (ws) => WsLibProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);
