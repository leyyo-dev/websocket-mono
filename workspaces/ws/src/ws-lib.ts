import type { IncomingMessage } from 'node:http';
import {
  backgroundWork,
  callLanguage,
  errorTexts,
  logger,
  toErrorResult,
  type ProviderFactory,
  type StopWork,
} from '@leyyo/core';
import {
  handshakeOf,
  InvalidMessageError,
  WsProvider,
  WsSetup,
  type WsAnswer,
  type WsInbound,
  type WsSessions,
  type WsSetupOptions,
  type WsUpgradeSource,
} from '@leyyo/websocket';
import { WebSocket, WebSocketServer, type RawData, type ServerOptions } from 'ws';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('WsLibProvider'));

/** Options of `.wsLib(...)`: those of the ws library's server. */
export type WsLibOptions = ServerOptions;

/** Options a ws server setup collects. */
export interface WsLibSetupOptions extends WsSetupOptions {
  readonly wsLib?: WsLibOptions;
}

/** The setup of a ws server: `.wsLib(...)`, `.ws(...)`, `.attach()`. */
export class WsLibSetup extends WsSetup<WsLibProvider, WsLibSetupOptions> {
  /** The ws library's own options. */
  wsLib(options: WsLibOptions): this {
    return this.set('wsLib', options);
  }
}

/** Options of the ws library that Leyyo owns; given ones are overridden, with a warning. */
const OWNED = [
  'server',
  'port',
  'host',
  'noServer',
  'path',
  'maxPayload',
  'clientTracking',
] as const;

/**
 * A frame of the client. Frames of the server have `type` and `data`, and `replyTo` when they
 * answer one with an `id`; an error is of type `error`, its data the public error.
 */
interface Frame {
  readonly type: string;
  readonly id?: string | number;
  readonly data?: unknown;
}

const isFrame = (value: unknown): value is Frame => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const { type, id } = value as Record<string, unknown>;
  return (
    typeof type === 'string' &&
    (id === undefined || typeof id === 'string' || typeof id === 'number')
  );
};

/** The text of a frame: the server keeps frames as Node buffers. */
const textOf = (raw: RawData): string =>
  Array.isArray(raw)
    ? Buffer.concat(raw).toString('utf8')
    : Buffer.isBuffer(raw)
      ? raw.toString('utf8')
      : new TextDecoder().decode(raw);

/**
 * Serves the message handlers of `@leyyo/websocket` with the ws library, on the port of the HTTP
 * server: `WsLibProvider.create().wsLib({ perMessageDeflate: false }).ws({ path: '/ws' }).attach()`.
 * Messages are JSON text frames (`type`, `id`, `data`); `native` is the ws server.
 */
export class WsLibProvider extends WsProvider<WebSocketServer> {
  readonly native: WebSocketServer;
  readonly library = 'ws';
  /** Stops the loop that pings the connections. */
  private _heartbeat: StopWork | undefined;
  private readonly _alive = new WeakSet<WebSocket>();

  /** The setup of a ws server: `.wsLib(...)`, `.ws(...)`, `.attach()`. */
  static create(name?: string): WsLibSetup {
    const factory: ProviderFactory<WsLibProvider, WsLibSetupOptions> = (o, n) =>
      new WsLibProvider(n, o);
    return new WsLibSetup(name, factory);
  }

  protected constructor(name: string | undefined, options: Readonly<WsLibSetupOptions>) {
    super('ws-lib', name, options.ws);
    const given = options.wsLib ?? {};
    const overridden = OWNED.filter((key) => given[key] !== undefined);
    if (overridden.length > 0) {
      log.warn('ws options are overridden by the leyyo ws options', { options: overridden });
    }
    this.native = new WebSocketServer({
      ...given,
      noServer: true,
      server: undefined,
      port: undefined,
      host: undefined,
      path: undefined,
      maxPayload: this.maxPayloadBytes,
      // The heartbeat and the shutdown walk `clients`; without tracking it is undefined and the
      // heartbeat's timer would end the process.
      clientTracking: true,
    });
  }

  /** Takes the upgrades of `fullPath` and starts the heartbeat. */
  start(upgrades: WsUpgradeSource, fullPath: string, sessions: WsSessions): void {
    upgrades.addUpgrade({
      path: fullPath,
      handle: (request, socket, head) => {
        // A client that resets the connection while it is refused: without a listener its
        // ECONNRESET would end the process. ws adds listeners of its own in `handleUpgrade`.
        socket.on('error', () => {
          socket.destroy();
        });
        if (!this.isOriginAllowed(request.headers.origin, request.headers.host)) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          return;
        }
        // Credentials that came with the upgrade are checked before it is accepted: a refusal is
        // an HTTP answer (401 with its challenge), not a connection closed with 1008.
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
            this.native.handleUpgrade(request, socket, head, (client) => {
              this._accept(client, request, sessions);
            });
          },
          () => {
            socket.destroy();
          },
        );
      },
    });
    // On `backgroundWork` of `@leyyo/core`: it never keeps the process alive.
    this._heartbeat = backgroundWork.every(
      'leyyo.websocket.ws.heartbeat',
      this.pingIntervalMs,
      () => {
        this._beat();
      },
    );
  }

  /**
   * Stops the heartbeat and the ws server; it waits for the close handshakes of the connections
   * at most `closeTimeoutMs`, then cuts the ones still open.
   */
  async close(signal?: AbortSignal): Promise<void> {
    this._heartbeat?.();
    this._heartbeat = undefined;
    const terminate = (): void => {
      for (const client of this.native.clients) {
        client.terminate();
      }
    };
    const deadline = setTimeout(terminate, this.closeTimeoutMs);
    deadline.unref();
    signal?.addEventListener('abort', terminate, { once: true });
    if (signal?.aborted === true) {
      terminate();
    }
    try {
      await new Promise<void>((resolve) => {
        this.native.close(() => {
          resolve();
        });
      });
    } catch (error) {
      terminate();
      throw error;
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', terminate);
    }
  }

  private _accept(client: WebSocket, request: IncomingMessage, sessions: WsSessions): void {
    this._alive.add(client);
    client.on('pong', () => {
      this._alive.add(client);
    });
    // A frame too large or not valid, or a socket reset: the library closes the connection
    // (1009, 1002, ...) and reports it here; without a listener it would end the process.
    client.on('error', (e) => {
      log.debug('websocket connection failed', e);
      if (client.readyState === WebSocket.OPEN) {
        client.close(1011);
      }
    });
    const send = (frame: Record<string, unknown>): void => {
      if (client.readyState !== WebSocket.OPEN) {
        return;
      }
      const text = JSON.stringify(frame);
      // A client that reads slower than it is sent to: closed, never buffered without end.
      if (client.bufferedAmount + Buffer.byteLength(text) > this.maxBufferedBytes) {
        client.close(1013, 'too much buffered');
        return;
      }
      client.send(text);
    };
    const session = sessions.open(
      {
        send: (type, data, fields) => {
          // More fields of the envelope (a live event's `position`) after the message's own.
          send(
            fields?.position === undefined
              ? { type, data }
              : { type, data, position: fields.position },
          );
        },
        close: (code, reason) => {
          client.close(code ?? 1000, reason);
        },
      },
      handshakeOf({
        url: request.url ?? '/',
        headers: request.headers,
        remoteAddress: request.socket.remoteAddress,
      }),
    );
    client.on('message', (raw, isBinary) => {
      const message = this._read(raw, isBinary, send);
      if (message !== undefined) {
        session.receive(message);
      }
    });
    client.on('close', (code, reason) => {
      session.closed(code, reason.toString());
    });
  }

  /** The message of a frame; a frame that is not one is answered with `InvalidMessageError`. */
  private _read(
    raw: RawData,
    isBinary: boolean,
    send: (frame: Record<string, unknown>) => void,
  ): WsInbound | undefined {
    let frame: unknown;
    try {
      frame = isBinary ? undefined : JSON.parse(textOf(raw));
    } catch {
      frame = undefined;
    }
    if (!isFrame(frame)) {
      // Refused before any handler: its text, with error texts, is in the default language.
      send({
        type: 'error',
        data: toErrorResult(new InvalidMessageError()).body,
        ...(errorTexts.source === undefined ? {} : { language: callLanguage.locale }),
      });
      return undefined;
    }
    const { type, id, data } = frame;
    if (id === undefined) {
      return { type, data };
    }
    return {
      type,
      data,
      answer: (answer: WsAnswer) => {
        send({
          ...('error' in answer
            ? { type: 'error', replyTo: id, data: answer.error }
            : { type, replyTo: id, data: answer.data }),
          ...(answer.language === undefined ? {} : { language: answer.language }),
        });
      },
    };
  }

  /** Closes the connections that missed the last ping, and pings the others. */
  private _beat(): void {
    for (const client of this.native.clients) {
      if (!this._alive.has(client)) {
        client.terminate();
        continue;
      }
      this._alive.delete(client);
      client.ping();
    }
  }
}
