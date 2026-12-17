import type { Duplex } from 'node:stream';
import { logger, type ProviderFactory } from '@leyyo/core';
import {
  handshakeOf,
  WsProvider,
  WsSetup,
  type WsAnswer,
  type WsSessions,
  type WsSetupOptions,
  type WsUpgradeSource,
} from '@leyyo/websocket';
import { Server as Engine } from 'engine.io';
import { Server, type ServerOptions, type Socket } from 'socket.io';

const log = logger.named('leyyo.websocket.SocketIoProvider');

/** Options of `.socketIo(...)`: those of the Socket.IO server. */
export type SocketIoOptions = Partial<ServerOptions>;

/** Options a Socket.IO server setup collects. */
export interface SocketIoSetupOptions extends WsSetupOptions {
  readonly socketIo?: SocketIoOptions;
}

/** The setup of a Socket.IO server: `.socketIo(...)`, `.ws(...)`, `.attach()`. */
export class SocketIoSetup extends WsSetup<SocketIoProvider, SocketIoSetupOptions> {
  /** Socket.IO's own options. */
  socketIo(options: SocketIoOptions): this {
    return this.set('socketIo', options);
  }
}

/** Options of Socket.IO that Leyyo owns; given ones are overridden, with a warning. */
const OWNED = [
  'path',
  'transports',
  'maxHttpBufferSize',
  'cors',
  'pingInterval',
  'allowRequest',
  'serveClient',
] as const;

/** The code a Socket.IO connection reports when it closed: it carries none of its own. */
const NO_STATUS = 1005;

/**
 * Serves the message handlers of `@leyyo/websocket` with Socket.IO, on the port of the HTTP
 * server: `SocketIoProvider.create().socketIo({ pingTimeout }).ws({ path: '/ws' }).attach()`.
 * An event is a message: its name the type, its first argument the data, its acknowledgement the
 * answer (`{ data }` or `{ error }`). Only the websocket transport is served (no long polling);
 * close codes do not reach Socket.IO clients. `native` is the Socket.IO server.
 */
export class SocketIoProvider extends WsProvider<Server> {
  readonly native: Server;
  private readonly _upgraded = new Set<Duplex>();
  private _closing = false;
  readonly library = 'socket.io';
  private readonly _options: SocketIoOptions;

  /** The setup of a Socket.IO server: `.socketIo(...)`, `.ws(...)`, `.attach()`. */
  static create(name?: string): SocketIoSetup {
    const factory: ProviderFactory<SocketIoProvider, SocketIoSetupOptions> = (o, n) =>
      new SocketIoProvider(n, o);
    return new SocketIoSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<SocketIoSetupOptions>) {
    super('socket-io', name, options.ws);
    const given = options.socketIo ?? {};
    const overridden = OWNED.filter((key) => given[key] !== undefined);
    if (overridden.length > 0) {
      log.warn('socket.io options are overridden by the leyyo ws options', {
        options: overridden,
      });
    }
    // The upgrades come through the HTTP server at the ws path, and the origin is checked by
    // `allowRequest`; Socket.IO's own path and its cors middleware would only disagree.
    const own: SocketIoOptions = { ...given };
    delete own.path;
    delete own.cors;
    this._options = {
      ...own,
      serveClient: false,
      transports: ['websocket'],
      maxHttpBufferSize: this.maxPayloadBytes,
      pingInterval: this.pingIntervalMs,
      allowRequest: (request, done) => {
        const isAllowed = this.isOriginAllowed(request.headers.origin, request.headers.host);
        done(isAllowed ? null : 'origin not allowed', isAllowed);
      },
    };
    this.native = new Server(this._options);
  }

  /** Takes the upgrades of `fullPath` (Socket.IO clients add a trailing slash). */
  start(upgrades: WsUpgradeSource, fullPath: string, sessions: WsSessions): void {
    const engine = new Engine(this._options);
    this.native.bind(engine);
    this.native.on('connection', (socket) => {
      this._accept(socket, sessions);
    });
    for (const path of [fullPath, `${fullPath}/`]) {
      upgrades.addUpgrade({
        path,
        handle: (request, socket, head) => {
          if (this._closing) {
            socket.destroy();
            return;
          }
          this._upgraded.add(socket);
          socket.once('close', () => {
            this._upgraded.delete(socket);
          });
          // Credentials that came with the upgrade are checked before Socket.IO takes it: a
          // refusal is an HTTP answer (401 with its challenge); `allowRequest` could only answer
          // Socket.IO's own 400 or 403.
          const handshake = handshakeOf({
            url: request.url ?? '/',
            headers: request.headers,
            remoteAddress: request.socket.remoteAddress,
          });
          void sessions.authorize(handshake).then(
            (refusal) => {
              if (refusal !== undefined) {
                this.refuseUpgrade(socket, refusal);
                return;
              }
              engine.handleUpgrade(request, socket, head);
            },
            () => {
              socket.destroy();
            },
          );
        },
      });
    }
  }

  /** Stops Socket.IO and cuts its own upgraded sockets if graceful close runs out of time. */
  async close(signal?: AbortSignal): Promise<void> {
    this._closing = true;
    const terminate = (): void => {
      for (const socket of this._upgraded) {
        socket.destroy();
      }
    };
    const deadline = setTimeout(terminate, this.closeTimeoutMs);
    deadline.unref();
    signal?.addEventListener('abort', terminate, { once: true });
    if (signal?.aborted === true) {
      terminate();
    }
    try {
      await this.native.close();
    } catch (error) {
      terminate();
      throw error;
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', terminate);
    }
  }

  private _accept(socket: Socket, sessions: WsSessions): void {
    const session = sessions.open(
      {
        send: (type, data, fields) => {
          // The bytes waiting on the connection's socket (only the websocket transport is served):
          // a client that reads slower than it is sent to is disconnected, never buffered without end.
          if (socket.request.socket.writableLength > this.maxBufferedBytes) {
            socket.disconnect(true);
            return;
          }
          // More fields of the envelope (a live event's `position`) as a second argument.
          if (fields?.position === undefined) {
            socket.emit(type, data);
          } else {
            socket.emit(type, data, { position: fields.position });
          }
        },
        close: () => {
          socket.disconnect(true);
        },
      },
      handshakeOf({
        url: socket.request.url ?? '/',
        headers: socket.request.headers,
        remoteAddress: socket.request.socket.remoteAddress,
      }),
    );
    socket.onAny((type: string, ...args: unknown[]) => {
      const last = args.at(-1);
      const ack = typeof last === 'function' ? (last as (answer: unknown) => void) : undefined;
      const data = ack === undefined || args.length > 1 ? args[0] : undefined;
      session.receive({
        type,
        data,
        ...(ack === undefined
          ? {}
          : {
              answer: (answer: WsAnswer) => {
                ack(answer);
              },
            }),
      });
    });
    socket.on('disconnect', (reason) => {
      session.closed(NO_STATUS, reason);
    });
  }
}
