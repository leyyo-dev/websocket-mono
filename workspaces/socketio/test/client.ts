import type { WsAnswer } from '@leyyo/websocket';
import type { SuiteClient } from '@leyyo/websocket-testing';
import { io } from 'socket.io-client';

/** A Socket.IO client on the websocket transport. */
export function connect(
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<SuiteClient> {
  return connectOver(['websocket'], url, headers);
}

/** A Socket.IO client: events are messages, acknowledgements their answers. */
export function connectOver(
  transports: readonly ('polling' | 'websocket')[],
  url: string,
  headers: Readonly<Record<string, string>>,
): Promise<SuiteClient> {
  const parsed = new URL(url);
  const socket = io(`http://${parsed.host}`, {
    path: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams),
    transports: [...transports],
    extraHeaders: { ...headers },
    reconnection: false,
    forceNew: true,
  });
  const closed = new Promise<undefined>((resolve) => {
    socket.on('disconnect', () => {
      resolve(undefined);
    });
  });
  const client: SuiteClient = {
    request: (type, data) => socket.emitWithAck(type, data) as Promise<WsAnswer>,
    emit: (type, data) => {
      socket.emit(type, data);
    },
    next: (type) =>
      new Promise((resolve) => {
        socket.once(type, resolve);
      }),
    closed,
    hasCloseCodes: false,
    close: () => {
      socket.disconnect();
    },
  };
  return new Promise((resolve, reject) => {
    socket.once('connect', () => {
      resolve(client);
    });
    socket.once('connect_error', reject);
  });
}
