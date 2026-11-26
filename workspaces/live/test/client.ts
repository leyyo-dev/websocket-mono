import { WebSocket } from '@leyyo/websocket-ws';

/** A frame the server sent. */
export interface Frame {
  readonly type: string;
  readonly replyTo?: string;
  readonly data?: unknown;
  readonly position?: string;
}

/** A raw client of the ws provider's JSON frames, for the Live tests. */
export interface LiveClient {
  /** Sends a message with an id and waits for the frame that answers it. */
  request(type: string, data: unknown): Promise<Frame>;
  /** Sends a frame as it is. */
  emit(frame: Record<string, unknown>): void;
  /** The frames sent unasked so far (no `replyTo`). */
  readonly pushed: Frame[];
  /** The next frame sent unasked of a type. */
  next(type: string): Promise<Frame>;
  /** Settles with the close code once the connection closed. */
  readonly closed: Promise<number>;
  close(): void;
}

/** Opens a client on `url`. */
export async function connectLive(url: string): Promise<LiveClient> {
  const socket = new WebSocket(url);
  const waiting = new Map<string, (frame: Frame) => void>();
  const listeners: { type: string; take: (frame: Frame) => void }[] = [];
  const pushed: Frame[] = [];
  let next = 0;
  const closed = new Promise<number>((resolve) => {
    socket.on('close', (code) => {
      resolve(code);
    });
  });
  socket.on('message', (raw) => {
    const frame = JSON.parse((raw as Buffer).toString('utf8')) as Frame;
    if (frame.replyTo !== undefined) {
      waiting.get(frame.replyTo)?.(frame);
      waiting.delete(frame.replyTo);
      return;
    }
    pushed.push(frame);
    const index = listeners.findIndex((l) => l.type === frame.type);
    if (index >= 0) {
      listeners.splice(index, 1)[0]?.take(frame);
    }
  });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  return {
    request: (type, data) => {
      next += 1;
      const id = String(next);
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        socket.send(JSON.stringify({ type, id, data }));
      });
    },
    emit: (frame) => {
      socket.send(JSON.stringify(frame));
    },
    pushed,
    next: (type) =>
      new Promise((resolve) => {
        listeners.push({ type, take: resolve });
      }),
    closed,
    close: () => {
      socket.close();
    },
  };
}
