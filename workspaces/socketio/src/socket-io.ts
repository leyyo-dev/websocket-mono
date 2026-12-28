import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { DeveloperError, logger, type ProviderFactory } from '@leyyo/core';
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
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('SocketIoProvider'));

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
  'maxHttpBufferSize',
  'cors',
  'pingInterval',
  'allowRequest',
  'serveClient',
] as const;

/** The transports of Socket.IO that Leyyo serves. */
const SERVED: readonly string[] = ['polling', 'websocket'];

/** How long a browser keeps the answer of a preflight of the long polling, in seconds. */
const PREFLIGHT_MAX_AGE_S = 600;

/** The code a Socket.IO connection reports when it closed: it carries none of its own. */
const NO_STATUS = 1005;

/**
 * Serves the message handlers of `@leyyo/websocket` with Socket.IO, on the port of the HTTP
 * server: `SocketIoProvider.create().socketIo({ pingTimeout }).ws({ path: '/ws' }).attach()`.
 * An event is a message: its name the type, its first argument the data, its acknowledgement the
 * answer (`{ data }` or `{ error }`). The websocket transport is served unless
 * `.socketIo({ transports: ['polling', 'websocket'] })` asks for long polling too, which runs on
 * the plain requests of the ws path (`HttpServerProvider.addRawPath` of `@leyyo/server`) behind the
 * same origin check, authentication and limits as the upgrade. Close codes do not reach Socket.IO
 * clients. `native` is the Socket.IO server.
 */
export class SocketIoProvider extends WsProvider<Server> {
  readonly native: Server;
  private readonly _upgraded = new Set<Duplex>();
  private _closing = false;
  readonly library = 'socket.io';
  /** Whether long polling is served beside (or instead of) the websocket transport. */
  readonly hasPolling: boolean;
  private readonly _options: SocketIoOptions;
  /** The session ids of the connections Socket.IO holds open. */
  private readonly _open = new Set<string>();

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
    const transports: readonly string[] = given.transports ?? ['websocket'];
    if (transports.length === 0 || transports.some((i) => !SERVED.includes(i))) {
      throw new DeveloperError(
        'leyyo.websocket.socket-io.invalid-transports',
        `The Socket.IO transports are 'websocket' and 'polling', not ${JSON.stringify(transports)}`,
        {
          transports,
          hint: 'Leyyo serves Socket.IO over the upgrades (websocket) and the plain requests (polling) of the HTTP server; another transport (webtransport) has no way in.',
          fix: "Leave transports out for websocket alone, or ask for both: SocketIoProvider.create().socketIo({ transports: ['polling', 'websocket'] }).attach().",
        },
      );
    }
    this.hasPolling = transports.includes('polling');
    // The upgrades come through the HTTP server at the ws path, and the origin is checked by
    // `allowRequest`; Socket.IO's own path and its cors middleware would only disagree.
    const own: SocketIoOptions = { ...given };
    delete own.path;
    delete own.cors;
    this._options = {
      ...own,
      serveClient: false,
      transports: [...transports] as NonNullable<SocketIoOptions['transports']>,
      maxHttpBufferSize: this.maxPayloadBytes,
      pingInterval: this.pingIntervalMs,
      allowRequest: (request, done) => {
        const isAllowed = this.isOriginAllowed(request.headers.origin, request.headers.host);
        done(isAllowed ? null : 'origin not allowed', isAllowed);
      },
    };
    this.native = new Server(this._options);
  }

  /**
   * Takes the upgrades of `fullPath` (Socket.IO clients add a trailing slash), and with long
   * polling the plain requests of it and below.
   * @throws {DeveloperError} `leyyo.websocket.socket-io.polling-unsupported` when long polling is
   * asked for and the source hands no raw requests on.
   */
  start(upgrades: WsUpgradeSource, fullPath: string, sessions: WsSessions): void {
    if (this.hasPolling && upgrades.addRawPath === undefined) {
      throw new DeveloperError(
        'leyyo.websocket.socket-io.polling-unsupported',
        'Socket.IO long polling needs an HTTP server that hands on the raw requests of a path',
        {
          path: fullPath,
          hint: 'Long polling is plain GET and POST requests below the ws path, which Socket.IO answers itself; the HTTP server provider hands them on with addRawPath, which this one does not have (an @leyyo/server before raw paths, or an upgrade source of its own without addRawPath).',
          fix: 'Update @leyyo/server and its provider (npm update @leyyo/server @leyyo/server-node), or serve the websocket transport alone: leave transports out of .socketIo(...).',
        },
      );
    }
    const engine = new Engine(this._options);
    engine.on(
      'connection',
      (connection: { readonly id: string; once(event: 'close', listener: () => void): void }) => {
        this._open.add(connection.id);
        connection.once('close', () => {
          this._open.delete(connection.id);
        });
      },
    );
    this.native.bind(engine);
    this.native.on('connection', (socket) => {
      this._accept(socket, sessions);
    });
    if (this.hasPolling) {
      upgrades.addRawPath?.({
        path: fullPath,
        handle: (request, response) => this._poll(engine, sessions, request, response),
      });
    }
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
          const handshake = handshakeOf({
            url: request.url ?? '/',
            headers: request.headers,
            remoteAddress: request.socket.remoteAddress,
          });
          // A connection that began with long polling was authorized by its first request; its
          // session id is its secret, and Socket.IO refuses an upgrade with an unknown one.
          if (this._open.has(handshake.query['sid'] ?? '')) {
            engine.handleUpgrade(request, socket, head);
            return;
          }
          // Credentials that came with the upgrade are checked before Socket.IO takes it: a
          // refusal is an HTTP answer (401 with its challenge); `allowRequest` could only answer
          // Socket.IO's own 400 or 403.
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

  /**
   * Answers one request of the long polling, behind what an upgrade passes: the origin check on
   * every request (with the CORS headers a browser of an allowed origin needs to read the answer,
   * and its preflight), and on the request that opens a connection (no `sid`) the security of the
   * connect handlers, refused as an HTTP answer. The body limit (`maxPayloadBytes`) and the
   * heartbeat are Socket.IO's, set as for the websocket transport.
   */
  private async _poll(
    engine: Engine,
    sessions: WsSessions,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    if (this._closing) {
      this._answer(response, 503, { Connection: 'close' });
      return;
    }
    const origin = request.headers.origin;
    if (!this.isOriginAllowed(origin, request.headers.host)) {
      // The body Socket.IO itself answers a refused handshake with.
      this._answer(response, 403, {}, { code: 4, message: 'Forbidden' });
      return;
    }
    if (origin !== undefined) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Credentials', 'true');
      response.setHeader('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      const asked = request.headers['access-control-request-headers'];
      this._answer(response, 204, {
        'Access-Control-Allow-Methods': 'GET, POST',
        ...(asked === undefined ? {} : { 'Access-Control-Allow-Headers': asked }),
        'Access-Control-Max-Age': String(PREFLIGHT_MAX_AGE_S),
      });
      return;
    }
    try {
      const handshake = handshakeOf({
        url: request.url ?? '/',
        headers: request.headers,
        remoteAddress: request.socket.remoteAddress,
      });
      if (handshake.query['sid'] === undefined) {
        const refusal = await sessions.authorize(handshake);
        if (refusal !== undefined) {
          this._answer(response, refusal.status, refusal.headers, refusal.body);
          return;
        }
      }
      engine.handleRequest(request, response);
    } catch (error) {
      log.error('a socket.io polling request failed', error);
      if (response.headersSent) {
        response.destroy();
      } else {
        this._answer(response, 500, { Connection: 'close' });
      }
    }
  }

  /** Writes a whole answer of the provider's own: a status, headers and a JSON body or none. */
  private _answer(
    response: ServerResponse,
    status: number,
    headers: Readonly<Record<string, string>>,
    body?: unknown,
  ): void {
    const text = body === undefined ? '' : JSON.stringify(body);
    for (const [name, value] of Object.entries(headers)) {
      // Header values of an error are the server's own; a line break would split the answer.
      if (!/[\r\n]/.test(name) && !/[\r\n]/.test(value)) {
        response.setHeader(name, value);
      }
    }
    if (body !== undefined) {
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    if (status !== 204) {
      response.setHeader('Content-Length', String(Buffer.byteLength(text)));
    }
    response.writeHead(status);
    response.end(text);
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

  /**
   * The bytes waiting to go out to a connection. On the websocket transport those of its socket;
   * on long polling nothing is on a socket between two polls, so the messages handed to Socket.IO
   * since it last gave them to a poll are counted (`queued`).
   */
  private _waitingOf(socket: Socket, queued: number): number {
    const transport = socket.conn.transport as {
      readonly name: string;
      readonly socket?: { readonly bufferedAmount?: unknown };
    };
    if (transport.name === 'polling') {
      return queued;
    }
    const buffered = transport.socket?.bufferedAmount;
    return typeof buffered === 'number' ? buffered : socket.request.socket.writableLength;
  }

  /** About the bytes a message takes on the wire: its text or bytes, else its JSON. */
  private _sizeOf(type: string, data: unknown): number {
    if (typeof data === 'string') {
      return type.length + Buffer.byteLength(data);
    }
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
      return type.length + data.byteLength;
    }
    try {
      // `undefined` for what JSON leaves out (a function, `undefined`).
      const text = JSON.stringify(data) as string | undefined;
      return type.length + (text?.length ?? 0);
    } catch {
      return type.length;
    }
  }

  private _accept(socket: Socket, sessions: WsSessions): void {
    // What long polling holds for the next poll (`_waitingOf`); Socket.IO empties it at a poll.
    let queued = 0;
    socket.conn.on('drain', () => {
      queued = 0;
    });
    const session = sessions.open(
      {
        send: (type, data, fields) => {
          // A client that reads slower than it is sent to is disconnected, never buffered
          // without end.
          if (this._waitingOf(socket, queued) > this.maxBufferedBytes) {
            socket.disconnect(true);
            return;
          }
          if (socket.conn.transport.name === 'polling') {
            queued += this._sizeOf(type, data);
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
