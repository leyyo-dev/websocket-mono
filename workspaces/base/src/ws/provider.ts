import { STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { config, DeveloperError, provider, Provider, ProviderSetup } from '@leyyo/core';
import type { PublicError } from '@leyyo/core';
import type { HttpUpgrade } from '@leyyo/server';
import { closeCodeCheck, WsConfig } from '../config/ws.config.ts';
import { originCheck } from '@leyyo/server';
import { wsAttachWatch } from './attach-watch.ts';
import type { WsPlug } from './plug.ts';

/** The upgrade request a connection came in with, whatever the library. */
export interface WsHandshake {
  /** The path without the query: `/orders-api/ws`. */
  readonly path: string;
  readonly query: Readonly<Record<string, string>>;
  /** Header names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
  /** The client's address, when known; for logs only (`CallRequest.ip` of `@leyyo/core`). */
  readonly ip?: string;
  /**
   * The address of the connection (`socket.remoteAddress`), which no header can change
   * (`CallRequest.peer` of `@leyyo/core`): what the rate limit, the address lists and the trusted
   * gateways read. A proxy's address when the client came through one.
   */
  readonly peer?: string;
}

/**
 * What a message handler answers: its data, or its error. `language` names the locale of the
 * texts it carries (`callLanguage.locale`), by the rule every Leyyo transport follows for
 * `Content-Language`: an error whose message the error texts wrote (the process has error texts,
 * the error is not the hidden `leyyo.core.InternalError`), or data of a call that set a language of its own
 * (`callLanguage.given`); none otherwise. Providers write it next to the answer.
 */
export type WsAnswer =
  | { readonly data: unknown; readonly language?: string }
  | {
      readonly error: PublicError & { readonly correlationId?: string };
      readonly language?: string;
    };

/** A message as the server sees it, whatever the library. */
export interface WsInbound {
  /** The message type, e.g. `orders.create`. */
  readonly type: string;
  readonly data: unknown;
  /** Sends the answer, when the client asked for one (an id, an acknowledgement). */
  readonly answer?: (answer: WsAnswer) => void;
}

/**
 * More fields of a message the server sends unasked, beside `type` and `data`: `position`, the
 * place of a live event of `@leyyo/websocket-live` in its stream. The `ws` provider writes them
 * into the frame; Socket.IO gives them as a second argument of the event.
 */
export interface WsSendFields {
  readonly position?: string;
}

/** One open socket of a provider, as the server drives it. */
export interface WsSocket {
  /** Sends a message the client did not ask for, with more fields of its envelope when given. */
  send(type: string, data: unknown, fields?: WsSendFields): void;
  /** Closes the socket; 1000 (normal) by default. */
  close(code?: number, reason?: string): void;
}

/** What the server does with the events of one connection; the provider calls it. */
export interface WsSession {
  receive(message: WsInbound): void;
  /** The socket closed, by either side. */
  closed(code: number, reason: string): void;
}

/**
 * The answer to an upgrade the security of the connect handlers refused (websocket-167): the
 * status (401, 403, ...), the headers the error asked for (`WWW-Authenticate` of a 401) and the
 * error body, as an HTTP answer of the server would carry them.
 */
export interface WsRefusal {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: PublicError;
}

/** Where a provider hands its new connections: the server. */
export interface WsSessions {
  /**
   * Runs the security middleware of the `@OnConnect` handlers on the upgrade request, before the
   * provider accepts the connection (websocket-167): credentials that came with the upgrade (a
   * header, a cookie) and do not pass refuse it with the status of HTTP, so a client learns of it
   * as of any refused request. `undefined` when they pass (the connect handlers then run on the
   * connection, their security again). Authentication by the first message (`@OnAuthenticate`)
   * is not concerned: its connect handlers are `@Public`, and its refusals stay closes (1008),
   * the only answer a browser can read.
   */
  authorize(handshake: WsHandshake): Promise<WsRefusal | undefined>;
  open(socket: WsSocket, handshake: WsHandshake): WsSession;
}

/** The messages one connection may send in a window of time (`messageRate` of `WsOptions`). */
export interface WsMessageRate {
  /** The messages a window takes; one more closes the connection. */
  readonly limit: number;
  /** The length of a window, counted from its first message. */
  readonly windowMs: number;
}

/** Leyyo options of every WebSocket server (`.ws(...)`). */
export interface WsOptions {
  /**
   * Carries `wsServer.broadcast` and `toRoom` to every pod, e.g. `pubsubRelay()` of
   * `@leyyo/websocket-pubsub`; without one they reach this pod's connections only.
   */
  readonly relay?: WsRelay;
  /**
   * Packages that take messages of their own types beside the handlers, e.g. `wsLive()` of
   * `@leyyo/websocket-live`; none by default, and a server without them works as it did.
   */
  readonly plugs?: readonly WsPlug[];
  /** Below the HTTP server's context path; `/ws` by default. */
  readonly path?: string;
  /** The largest message; 1 MB by default. A larger one closes the connection (1009). */
  readonly maxPayloadBytes?: number;
  /**
   * The `Origin` values a browser may connect from. Without a list only a browser of the same
   * origin connects (its `Origin` names the host of the upgrade's `Host` header); a client without
   * `Origin` (not a browser) connects either way.
   */
  readonly allowedOrigins?: readonly string[];
  /** Heartbeat; a connection that misses one is closed. 30 000 by default. */
  readonly pingIntervalMs?: number;
  /**
   * The headers an `auth` message may replace on an open connection (a new token before the old
   * one expires); `['authorization']` by default, names in any case.
   */
  readonly credentialHeaders?: readonly string[];
  /**
   * How long a connection has to authenticate with an `auth` message (verified by the
   * `@OnAuthenticate` handlers) before it is closed (1008, policy violation); `0` waits without
   * end. `WS_AUTH_TIMEOUT_MS`, 10 000 by default; this option wins over it. A server without an
   * `@OnAuthenticate` handler has no deadline unless it is stated (see `isAuthRequired`).
   */
  readonly authTimeoutMs?: number;
  /**
   * Whether a connection must authenticate before anything else: until an `auth` message passed
   * the `@OnAuthenticate` handlers, every other message but `ping` is answered with
   * `UnauthenticatedConnectionError` (401) and no send, broadcast or room message reaches it.
   * A message that comes while an `auth` is being verified waits for it instead
   * (`maxAuthWaitMessages`).
   * `WS_IS_AUTH_REQUIRED`, on by default; this option wins over it. A server with no
   * `@OnAuthenticate` handler is public while neither this option, `authTimeoutMs` nor their keys
   * state otherwise; stated without a handler, the start stops (`leyyo.websocket.no-authenticate`).
   */
  readonly isAuthRequired?: boolean;
  /**
   * The close code of a connection closed for its credentials: the auth deadline, the expiry of
   * its token, a call of `@leyyo/websocket-live` before it authenticated. 1008 (policy violation)
   * or a code of 3000-4999 (4401, so a client tells a token problem from any other close);
   * `WS_AUTH_CLOSE_CODE`, 1008 by default; this option wins over it. Socket.IO carries no close
   * codes.
   */
  readonly authCloseCode?: number;
  /**
   * Whether the context fields of the upgrade's W3C `baggage` header are taken into the
   * connection (`propagation.fromInbound`). The transport's own setting wins; without one
   * `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core` decides (none by default; connections run as
   * `ws`), so a client outside cannot set them. Turn it on for an internal service whose callers
   * are other services (behind the gateway).
   * The trace context (`traceparent`) is read either way.
   */
  readonly isBaggageTrusted?: boolean;
  /**
   * The connections this pod may have open at once; none by default. An upgrade beyond it is
   * refused with 503 (`WsServerFullError`), so the client tries again, on another pod perhaps.
   */
  readonly maxConnections?: number;
  /**
   * The connections one address (`peer` of the handshake: the socket's, no header's) may have
   * open on this pod at once; none by default. An upgrade beyond it is refused with 429
   * (`PeerConnectionsFullError`). Behind a proxy or a gateway every client has its address: leave
   * it out there and limit at the proxy.
   */
  readonly maxConnectionsPerPeer?: number;
  /**
   * The messages of one connection whose handlers run at the same time; 32 by default. A message
   * beyond it closes the connection (1008, policy violation).
   */
  readonly maxMessagesInFlight?: number;
  /**
   * The messages of one connection that may wait for its pending `auth` (they came behind it,
   * before its answer); 16 by default, `0` lets none wait. A message beyond it is answered at once
   * with `AuthWaitFullError` (429) and not kept. A waiting message counts as running
   * (`maxMessagesInFlight`), so keep it below that.
   */
  readonly maxAuthWaitMessages?: number;
  /**
   * The bytes of data (as JSON; a text or binary value by its length) the messages of one
   * connection that wait for its pending `auth` may hold together; `maxPayloadBytes` by default
   * (one message of the largest size), `0` lets none with data wait. A message that would pass it
   * is answered at once with `AuthWaitFullError` (429) and not kept.
   */
  readonly maxAuthWaitBytes?: number;
  /**
   * The messages one connection may send in a window of time, a fixed window counted from its
   * first message (`{ limit: 100, windowMs: 10_000 }`); none by default. A message beyond it closes
   * the connection (1008, policy violation): `maxMessagesInFlight` caps the handlers running at
   * once, this caps a client that sends quick messages one after another.
   */
  readonly messageRate?: WsMessageRate;
  /**
   * The bytes one connection may have waiting to go out; 4 MB by default. A send beyond it closes
   * the connection (1013, try again later) instead of buffering without end for a slow client.
   */
  readonly maxBufferedBytes?: number;
  /**
   * How long a shutdown waits for the connections to finish their close handshake (1001); 5 000
   * by default. The connections still open after it are cut.
   */
  readonly closeTimeoutMs?: number;
  /**
   * The shared bound for WebSocket shutdown, including handlers and the provider; 10 000 by
   * default. Work still running when the deadline expires is logged.
   */
  readonly drainTimeoutMs?: number;
}

/** A message sent to every connection (no `room`) or to a room, on every pod. */
export interface WsRelayMessage {
  readonly room?: string;
  readonly type: string;
  readonly data: unknown;
}

/**
 * Carries the messages of `wsServer.broadcast` and `toRoom` to every pod of the service, this one
 * included; each pod sends them to its own connections. `wsServer` starts it after mounting and
 * stops it when it closes.
 */
export interface WsRelay {
  /**
   * Starts taking the messages of every pod; `deliver` sends one to this pod's connections. It
   * checks the message first: one of another shape is dropped and logged, never sent.
   * A relay should cancel its pending native work when the signal is aborted.
   */
  start(deliver: (message: WsRelayMessage) => void, signal?: AbortSignal): Promise<void>;
  /** Sends a message to every pod, this one included. */
  publish(message: WsRelayMessage): Promise<void>;
  /** Stops taking messages. */
  stop(): Promise<void>;
}

/** Options a WebSocket server setup collects, by setup method. */
export interface WsSetupOptions {
  readonly ws?: WsOptions;
}

/** The setup of a WebSocket server: `.ws(...)`, the library's own method, `.attach()`. */
export class WsSetup<
  P extends WsProvider,
  O extends WsSetupOptions = WsSetupOptions,
> extends ProviderSetup<P, O> {
  /** The options every WebSocket server takes. */
  ws(options: WsOptions): this {
    return this.set('ws', options);
  }
}

const PATH = /^(\/[a-z0-9]+(-[a-z0-9]+)*)+$/;

/**
 * The upgrade request a handshake is read from, whatever the runtime: on Node.js the parts of an
 * `IncomingMessage` (`url`, `headers`, `socket.remoteAddress`), on a fetch runtime those of its
 * `Request`.
 */
export interface WsUpgradeRequest {
  /** The request's URL: its path and query (`/orders-api/ws?room=a`), or the whole URL. */
  readonly url: string;
  /** The header values by name, in any case; a header given several times as a list. */
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /**
   * The address of the connection (`socket.remoteAddress` on Node.js), which no header can
   * change; unknown when left out.
   */
  readonly remoteAddress?: string | undefined;
}

/**
 * Where a provider takes the upgrades of its path from (`WsProvider.start`): the HTTP server it
 * shares its port with, `HttpServerProvider` of `@leyyo/server` on Node.js; a host of a fetch
 * runtime may be another, its `HttpUpgrade` a variant of its own.
 */
export interface WsUpgradeSource {
  /**
   * Hands upgrades to the handler. A removable source returns a disposer for this path (a
   * function); a source that returns nothing (`void`) still fits, and its path is never removed.
   */
  addUpgrade(upgrade: HttpUpgrade): unknown;
  /**
   * Hands the plain HTTP requests of a path prefix to the handler, for a transport that runs
   * without an upgrade (the long polling of Socket.IO); the disposer as for `addUpgrade`. A
   * source that cannot (a fetch runtime, an older `@leyyo/server`) leaves it out, and a provider
   * that needs it refuses to start there.
   */
  addRawPath?(raw: WsRawPath): unknown;
}

/**
 * The plain HTTP requests of a path prefix (the path itself and everything below it), as
 * `node:http` made them: `HttpRawPath` of `@leyyo/server` (`HttpServerProvider.addRawPath`).
 */
export interface WsRawPath {
  /** The full path prefix, context path included: `/orders-api/ws`. */
  readonly path: string;
  /** Answers a request; the handler writes the whole answer. */
  handle(request: IncomingMessage, response: ServerResponse): void | Promise<void>;
}

/**
 * The handshake of an upgrade request: its path, query and header values (one string each,
 * names in lower case), and the connection's address as `ip` and `peer`.
 */
export function handshakeOf(request: WsUpgradeRequest): WsHandshake {
  const url = new URL(request.url, 'http://localhost');
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) {
      headers[name.toLowerCase()] = typeof value === 'string' ? value : value.join(', ');
    }
  }
  return {
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers,
    // The connection's address, never a header's (`X-Forwarded-For` is the client's to choose).
    ...(request.remoteAddress === undefined
      ? {}
      : { ip: request.remoteAddress, peer: request.remoteAddress }),
  };
}

/**
 * The WebSocket library the application runs on (ws, Socket.IO), one per process, on the port of
 * the HTTP server. The handlers, the contexts, the rooms and the errors are Leyyo's; the provider
 * only takes connections and messages in and writes messages out.
 */
export abstract class WsProvider<N = unknown> extends Provider<N> {
  readonly area = 'ws';
  /**
   * The library as call endpoints name it, their `tech`: `ws`, `socket.io`. The server reports the
   * path and the message types with it (`callEndpointTool` of `@leyyo/core`).
   */
  abstract readonly library: string;
  /** Below the HTTP server's context path: `/ws`. */
  readonly path: string;
  readonly maxPayloadBytes: number;
  readonly pingIntervalMs: number;
  /** The headers an `auth` message may replace, in lower case. */
  readonly credentialHeaders: readonly string[];
  /** Carries broadcasts and rooms to every pod; `undefined` keeps them on this pod. */
  readonly relay: WsRelay | undefined;
  /** The plugs of the server (`plugs`), in their order. */
  readonly plugs: readonly WsPlug[];
  /**
   * Whether the upgrade's `baggage` header is read into the connection, as the setup said;
   * `undefined` leaves it to `PROPAGATION_TRUSTED_KINDS` of `@leyyo/core`.
   */
  readonly isBaggageTrusted: boolean | undefined;
  /** The connections this pod may have open at once; `undefined` for no limit. */
  readonly maxConnections: number | undefined;
  /** The connections one address may have open on this pod; `undefined` for no limit. */
  readonly maxConnectionsPerPeer: number | undefined;
  /** The messages of one connection whose handlers run at the same time. */
  readonly maxMessagesInFlight: number;
  /** The messages of one connection that may wait for its pending `auth`. */
  readonly maxAuthWaitMessages: number;
  /** The bytes of data those waiting messages may hold together. */
  readonly maxAuthWaitBytes: number;
  /** The messages one connection may send in a window of time; `undefined` for no limit. */
  readonly messageRate: WsMessageRate | undefined;
  /** The bytes one connection may have waiting to go out. */
  readonly maxBufferedBytes: number;
  /** How long a shutdown waits for the close handshakes. */
  readonly closeTimeoutMs: number;
  /** How long a shutdown waits for the handlers still running. */
  readonly drainTimeoutMs: number;
  private readonly _origins: ReadonlySet<string> | undefined;
  private readonly _authTimeoutMs: number | undefined;
  private readonly _isAuthRequired: boolean | undefined;
  private readonly _authCloseCode: number | undefined;

  /**
   * Takes the technology, the name and the options every WebSocket server shares.
   * @throws {DeveloperError} `leyyo.websocket.invalid-path`, `leyyo.websocket.invalid-auth-timeout`,
   * `leyyo.websocket.invalid-auth-close-code`, `leyyo.websocket.invalid-auth-wait`,
   * `leyyo.websocket.invalid-connection-limit`.
   */
  protected constructor(tech: string, name: string | undefined, options: WsOptions = {}) {
    super(tech, name);
    const path = options.path ?? '/ws';
    if (!PATH.test(path)) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-path',
        `The WebSocket path is kebab-case segments such as '/ws', not '${path}'`,
        {
          path,
          hint: 'The WebSocket path is joined to the context path of the HTTP server and matched on upgrades; it is lowercase kebab-case segments.',
          fix: "Give a kebab-case path: WsLibProvider.create().ws({ path: '/ws' }).attach(), or leave path out for '/ws'.",
        },
      );
    }
    this.path = path;
    const timeout = options.authTimeoutMs;
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || timeout < 0)) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-auth-timeout',
        `The authentication timeout is a whole number of milliseconds, 0 or more, not ${String(timeout)}`,
        {
          authTimeoutMs: timeout,
          hint: 'A connection that has not authenticated within authTimeoutMs is closed; 0 waits without end.',
          fix: 'Give whole milliseconds: WsLibProvider.create().ws({ authTimeoutMs: 10_000 }).attach().',
        },
      );
    }
    this._authTimeoutMs = timeout;
    const code = options.authCloseCode;
    if (code !== undefined && !closeCodeCheck.isAuthCode(code)) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-auth-close-code',
        `The close code of a credentials problem is 1008 or one of 3000-4999, not ${String(code)}`,
        {
          authCloseCode: code,
          hint: 'A connection closed for its credentials (the auth deadline, the expiry) gets 1008 (policy violation) by default; a service may pick a code of the range WebSocket leaves to applications instead, such as 4401.',
          fix: 'Give 1008 or a code of 3000-4999: WsLibProvider.create().ws({ authCloseCode: 4401 }).attach(), or leave it out for WS_AUTH_CLOSE_CODE.',
        },
      );
    }
    this._authCloseCode = code;
    this._isAuthRequired = options.isAuthRequired;
    this.maxPayloadBytes = options.maxPayloadBytes ?? 1_048_576;
    this.pingIntervalMs = options.pingIntervalMs ?? 30_000;
    this.credentialHeaders = (options.credentialHeaders ?? ['authorization']).map((h) =>
      h.toLowerCase(),
    );
    this.relay = options.relay;
    this.plugs = [...(options.plugs ?? [])];
    this.isBaggageTrusted = options.isBaggageTrusted;
    this.maxConnections = this._limitOf('maxConnections', options.maxConnections);
    this.maxConnectionsPerPeer = this._limitOf(
      'maxConnectionsPerPeer',
      options.maxConnectionsPerPeer,
    );
    this.maxMessagesInFlight = options.maxMessagesInFlight ?? 32;
    this.maxAuthWaitMessages = this._authWaitOf(
      'maxAuthWaitMessages',
      options.maxAuthWaitMessages,
      16,
    );
    this.maxAuthWaitBytes = this._authWaitOf(
      'maxAuthWaitBytes',
      options.maxAuthWaitBytes,
      this.maxPayloadBytes,
    );
    this.messageRate = this._rateOf(options.messageRate);
    this.maxBufferedBytes = options.maxBufferedBytes ?? 4_194_304;
    this.closeTimeoutMs = options.closeTimeoutMs ?? 5_000;
    this.drainTimeoutMs = options.drainTimeoutMs ?? 10_000;
    this._origins =
      options.allowedOrigins === undefined ? undefined : new Set(options.allowedOrigins);
  }

  /**
   * How long a connection has to authenticate: the setup's `authTimeoutMs`, else
   * `WS_AUTH_TIMEOUT_MS` when a source fills it, else 10 000 while authentication is required and
   * `0` (without end) while it is not.
   */
  get authTimeoutMs(): number {
    if (this._authTimeoutMs !== undefined) {
      return this._authTimeoutMs;
    }
    if (this._isFilled('WS_AUTH_TIMEOUT_MS')) {
      return config.get(WsConfig).authTimeoutMs;
    }
    return this.isAuthRequired ? 10_000 : 0;
  }

  /**
   * Whether a connection must authenticate before anything else: the setup's `isAuthRequired`,
   * else `WS_IS_AUTH_REQUIRED`, else on.
   */
  get isAuthRequired(): boolean {
    return this._isAuthRequired ?? (config.isLoaded ? config.get(WsConfig).isAuthRequired : true);
  }

  /**
   * Whether the authentication is stated rather than left to its defaults: the setup gives
   * `isAuthRequired` or `authTimeoutMs`, or a source fills `WS_IS_AUTH_REQUIRED` or
   * `WS_AUTH_TIMEOUT_MS`. A server without an `@OnAuthenticate` handler is public only while it is
   * not.
   */
  get isAuthStated(): boolean {
    return (
      this._isAuthRequired !== undefined ||
      this._authTimeoutMs !== undefined ||
      this._isFilled('WS_IS_AUTH_REQUIRED') ||
      this._isFilled('WS_AUTH_TIMEOUT_MS')
    );
  }

  /** Whether a config source gave `key` a value (not its default). */
  private _isFilled(key: string): boolean {
    return config.isLoaded && config.report().some((r) => r.key === key && r.status === 'filled');
  }

  /**
   * The close code of a connection closed for its credentials: the setup's `authCloseCode`, else
   * `WS_AUTH_CLOSE_CODE`, else 1008.
   */
  get authCloseCode(): number {
    return this._authCloseCode ?? (config.isLoaded ? config.get(WsConfig).authCloseCode : 1008);
  }

  /**
   * Whether a browser of `origin` may connect: one of `allowedOrigins`, or without a list the
   * origin of the upgrade itself (`host`, its `Host` header). A client without `Origin` (not a
   * browser) may.
   */
  /**
   * `messageRate`, checked.
   * @throws {DeveloperError} `leyyo.websocket.invalid-message-rate`.
   */
  private _rateOf(rate: WsMessageRate | undefined): WsMessageRate | undefined {
    if (rate === undefined) {
      return undefined;
    }
    if (
      !Number.isSafeInteger(rate.limit) ||
      rate.limit < 1 ||
      !Number.isSafeInteger(rate.windowMs) ||
      rate.windowMs < 1
    ) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-message-rate',
        'The message rate is a whole limit and a whole window of milliseconds, both 1 or more',
        {
          limit: rate.limit,
          windowMs: rate.windowMs,
          hint: 'A connection that sends more than limit messages in windowMs is closed (1008).',
          fix: 'WsLibProvider.create().ws({ messageRate: { limit: 100, windowMs: 10_000 } }).attach().',
        },
      );
    }
    return { limit: rate.limit, windowMs: rate.windowMs };
  }

  /**
   * A limit of the open connections, checked; `undefined` without one.
   * @throws {DeveloperError} `leyyo.websocket.invalid-connection-limit`.
   */
  private _limitOf(option: string, value: number | undefined): number | undefined {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-connection-limit',
        `${option} is a whole number, 1 or more, not ${String(value)}`,
        {
          option,
          value,
          hint: 'An upgrade beyond the limit is refused (503 for maxConnections, 429 for maxConnectionsPerPeer); a server that takes none is one without a provider.',
          fix: `Give a whole number: WsLibProvider.create().ws({ ${option}: 1_000 }).attach(), or leave it out for no limit.`,
        },
      );
    }
    return value;
  }

  /**
   * A bound of the messages that wait for a pending `auth`, checked; `fallback` without one.
   * @throws {DeveloperError} `leyyo.websocket.invalid-auth-wait`.
   */
  private _authWaitOf(option: string, value: number | undefined, fallback: number): number {
    if (value === undefined) {
      return fallback;
    }
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new DeveloperError(
        'leyyo.websocket.invalid-auth-wait',
        `${option} is a whole number, 0 or more, not ${String(value)}`,
        {
          option,
          value,
          hint: 'Messages that come behind an auth message wait for its answer, up to maxAuthWaitMessages messages and maxAuthWaitBytes bytes per connection; 0 lets none wait.',
          fix: 'Give whole numbers: WsLibProvider.create().ws({ maxAuthWaitMessages: 16, maxAuthWaitBytes: 65_536 }).attach(), or leave them out for 16 messages and maxPayloadBytes.',
        },
      );
    }
    return value;
  }

  protected isOriginAllowed(origin: string | undefined, host: string | undefined): boolean {
    return originCheck.isAllowed(origin, host, this._origins);
  }

  /**
   * Answers a refused upgrade on its socket and closes it: the status, the headers of the refusal
   * and its JSON body, as HTTP/1.1 (websocket-167).
   */
  protected refuseUpgrade(socket: Duplex, refusal: WsRefusal): void {
    const body = JSON.stringify(refusal.body);
    const lines = [
      `HTTP/1.1 ${String(refusal.status)} ${STATUS_CODES[refusal.status] ?? 'Error'}`,
      'Connection: close',
      'Content-Type: application/json; charset=utf-8',
      `Content-Length: ${String(Buffer.byteLength(body))}`,
      // Header values of an error are the server's own; a line break would split the answer.
      ...Object.entries(refusal.headers)
        .filter(([name, value]) => !/[\r\n]/.test(name) && !/[\r\n]/.test(value))
        .map(([name, value]) => `${name}: ${value}`),
    ];
    socket.end(`${lines.join('\r\n')}\r\n\r\n${body}`);
  }

  /**
   * Starts taking connections on the upgrades of `fullPath` of `upgrades` (the HTTP server) and
   * hands them to `sessions`; called once, before the HTTP server listens.
   */
  abstract start(upgrades: WsUpgradeSource, fullPath: string, sessions: WsSessions): void;

  /** Stops taking connections. Abort asks the provider to force-close remaining transports. */
  abstract close(signal?: AbortSignal): Promise<void>;
}

provider.defineArea<WsProvider>({
  area: 'ws',
  base: WsProvider,
  requires: ['http-server'],
  // The host mounts a server attached after its ready hook (record-39).
  onAttach: (ws) => {
    wsAttachWatch.added(ws);
  },
});
