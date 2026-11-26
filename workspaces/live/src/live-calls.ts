import { randomUUID } from 'node:crypto';
import { virtualCallHeaders } from '@leyyo/common-http';
import {
  asl,
  BaseError,
  callHandler,
  config,
  correlation,
  DeveloperError,
  logger,
  provider,
} from '@leyyo/core';
import {
  errorReply,
  httpServer,
  HttpServerProvider,
  replyHeaders,
  RouteNotFoundError,
  type HttpReply,
} from '@leyyo/server';
import { wsCall, wsMetrics, type WsPlugHost, type WsPlugMessage } from '@leyyo/websocket';
import {
  LiveHttpMethodItems,
  type LiveHttpMethod,
  type LiveHttpRequest,
  type LiveHttpResponse,
} from '@leyyo/websocket-types';
import { LiveConfig } from './config/live.config.ts';
import { InvalidLiveMessageError } from './errors/invalid-live-message.error.ts';
import { LiveBodyNotAllowedError } from './errors/live-body-not-allowed.error.ts';
import { LiveHeaderNotAllowedError } from './errors/live-header-not-allowed.error.ts';
import { LiveHeadersTooLargeError } from './errors/live-headers-too-large.error.ts';
import { LiveMediaTypeUnsupportedError } from './errors/live-media-type-unsupported.error.ts';
import { LiveStreamNotAcceptableError } from './errors/live-stream-not-acceptable.error.ts';
import { liveAnswers } from './live-answers.ts';

const log = logger.named('leyyo.websocket.live.LiveCalls');

/** The methods whose calls carry no body through the socket. */
const NO_BODY: readonly LiveHttpMethod[] = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Headers of the connection's request a call does not get: those of the upgrade itself, of its
 * body or connection, and its `Origin` (the upgrade's check of it is done; a call is no browser
 * request of its own).
 */
const NOT_INHERITED = new Set([
  'content-length',
  'content-type',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'expect',
  'host',
  'origin',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
]);

/** The media types of streamed answers, which a call through the socket cannot carry. */
const STREAMS = ['text/event-stream', 'application/x-ndjson'];

/** The prefix of Leyyo's own endpoints below the context path (probes, docs, hooks, ...). */
const RESERVED_PREFIX = '/leyyo';

/** How deep the body of a call may nest. */
const MAX_DEPTH = 64;

/**
 * The up direction of Live: the `http` message calls a route of the service through
 * `httpServer.dispatch` of `@leyyo/server`, as the connection's caller, and answers
 * `{ status, headers, body }`.
 */
export class LiveCalls {
  private _host: WsPlugHost | undefined;

  /** How long an expired connection keeps its running calls (`WS_LIVE_EXPIRY_GRACE_MS`). */
  get expiryGraceMs(): number {
    return this._settings().expiryGraceMs;
  }

  /**
   * Checks the settings of the calls.
   * @throws {DeveloperError} `leyyo.websocket.live.header-not-allowable` when
   * `WS_LIVE_CALL_HEADERS` lists a header no call may set.
   */
  mount(host: WsPlugHost): void {
    const { callHeaders, callDeniedHeaders } = this._settings();
    const refused = virtualCallHeaders.refused(callHeaders, callDeniedHeaders);
    if (refused.length > 0) {
      throw new DeveloperError(
        'leyyo.websocket.live.header-not-allowable',
        `WS_LIVE_CALL_HEADERS lists headers no call through the socket may set: ${refused.join(', ')}`,
        {
          headers: refused,
          provider: host.label,
          hint: 'A call through the socket runs as the caller of its connection: who the caller is, where the call comes from and what it carries across services come from the connection, never from a message.',
          fix: `Remove ${refused.join(', ')} from WS_LIVE_CALL_HEADERS.`,
        },
      );
    }
    this._host = host;
  }

  /**
   * Runs an `http` message: a connection that has not authenticated is closed without an answer
   * (`WS_AUTH_CLOSE_CODE`, `unauthenticated call`); a message without an `id` or of another shape
   * is answered with `InvalidLiveMessageError`; else the route answers.
   */
  async receive(message: WsPlugMessage): Promise<void> {
    const { connection } = message;
    if (!connection.isAuthenticated) {
      // No token, no connection: the client connects again and authenticates first.
      connection.close(this._host?.authCloseCode ?? 1008, 'unauthenticated call');
      return;
    }
    const request = message.isAsking ? this._read(message.data) : 'id';
    if (typeof request === 'string') {
      wsMetrics.handled('http', 'error');
      message.answer(liveAnswers.error(new InvalidLiveMessageError({ field: request })));
      return;
    }
    // Each call is a call of its own: its own correlation id, below the connection's context
    // (its path and connection id stay in the call fields).
    const response = await asl.fork('ws', async () => {
      asl.setCorrelationId(randomUUID());
      wsCall.set('event', 'http');
      callHandler.set('source', 'http');
      return this._result(await this._call(connection, request));
    });
    wsMetrics.handled('http', response.status < 400 ? 'ok' : 'error');
    message.answer({ data: response });
  }

  /** The call, or the first part of the message that is not valid. */
  private _read(data: unknown): LiveHttpRequest | string {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return 'data';
    }
    const { method, path, headers, body } = data as Record<string, unknown>;
    if (
      typeof method !== 'string' ||
      !(LiveHttpMethodItems as readonly string[]).includes(method)
    ) {
      return 'method';
    }
    if (typeof path !== 'string' || !path.startsWith('/') || path.includes('#')) {
      return 'path';
    }
    if (
      headers !== undefined &&
      (typeof headers !== 'object' ||
        headers === null ||
        Array.isArray(headers) ||
        !Object.values(headers).every((v) => typeof v === 'string'))
    ) {
      return 'headers';
    }
    if (body !== undefined && !this._isJson(body, 0)) {
      return 'body';
    }
    return {
      method: method as LiveHttpMethod,
      path,
      ...(headers === undefined ? {} : { headers: headers as Record<string, string> }),
      ...(body === undefined ? {} : { body }),
    };
  }

  /** Whether `value` is plain JSON (what a JSON frame holds; Socket.IO may carry bytes too). */
  private _isJson(value: unknown, depth: number): boolean {
    if (depth > MAX_DEPTH) {
      return false;
    }
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      return true;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value);
    }
    if (Array.isArray(value)) {
      return value.every((v) => this._isJson(v, depth + 1));
    }
    if (typeof value !== 'object') {
      return false;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    return (
      (proto === Object.prototype || proto === null) &&
      Object.values(value).every((v) => this._isJson(v, depth + 1))
    );
  }

  /** The reply of the route, or of the refusal of the call before it. */
  private async _call(
    connection: WsPlugMessage['connection'],
    request: LiveHttpRequest,
  ): Promise<HttpReply> {
    try {
      const own: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers ?? {})) {
        own[name.trim().toLowerCase()] = value;
      }
      const refused = this._refused(request, own);
      if (refused !== undefined) {
        return errorReply(refused);
      }
      const [pathOnly = '/', queryText = ''] = request.path.split('?', 2);
      const contextPath = provider.find(HttpServerProvider)?.contextPath ?? '';
      if (this._isInternal(pathOnly, contextPath)) {
        // Leyyo's own endpoints are never reached through the socket, as through a bulk.
        return errorReply(new RouteNotFoundError({ method: request.method, path: pathOnly }));
      }
      const reply = await httpServer.dispatch({
        method: request.method,
        path: pathOnly,
        query: this._query(queryText),
        headers: this._headers(connection.request.headers, own),
        body: request.body,
        files: {},
        ...(connection.handshake.ip === undefined ? {} : { ip: connection.handshake.ip }),
        ...(connection.handshake.peer === undefined ? {} : { peer: connection.handshake.peer }),
      });
      if (reply.stream !== undefined || this._isStream(reply.contentType)) {
        // An answer through the socket is one message: the handler's items are stopped (dispatch
        // reads a stream to its end where it cannot pipe it; its text is dropped here).
        reply.stream?.stop?.();
        return errorReply(new LiveStreamNotAcceptableError());
      }
      return reply;
    } catch (e) {
      log.error('a call through the socket failed', e);
      return errorReply(BaseError.cast(e));
    }
  }

  /**
   * Why a call is refused before its route: a body on a method without one (400), a body that is
   * not JSON (415), a streamed answer asked for (406), headers too many or too large (431) or not
   * allowed (400); `undefined` when it may run. The JSON `content-type` is taken out of `own`.
   */
  private _refused(request: LiveHttpRequest, own: Record<string, string>): BaseError | undefined {
    if (request.body !== undefined && NO_BODY.includes(request.method)) {
      return new LiveBodyNotAllowedError({ method: request.method });
    }
    const contentType = own['content-type'];
    if (contentType !== undefined) {
      const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
      if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) {
        return new LiveMediaTypeUnsupportedError({ mediaType });
      }
      // The body is JSON either way; the header says nothing more.
      delete own['content-type'];
    }
    if (this._isStream(own['accept'])) {
      return new LiveStreamNotAcceptableError();
    }
    const { callHeaders, callDeniedHeaders, callMaxHeaders, callMaxHeaderBytes } = this._settings();
    const refusal = virtualCallHeaders.check(own, {
      allowed: callHeaders,
      denied: callDeniedHeaders,
      maxHeaders: callMaxHeaders,
      maxHeaderBytes: callMaxHeaderBytes,
    });
    if (refusal === undefined) {
      return undefined;
    }
    if ('tooLarge' in refusal) {
      return new LiveHeadersTooLargeError({ ...refusal.tooLarge });
    }
    return new LiveHeaderNotAllowedError({ header: refusal.notAllowed });
  }

  /** Whether a media type (or an `accept` list) names a streamed answer. */
  private _isStream(mediaType: string | undefined): boolean {
    const text = mediaType?.toLowerCase() ?? '';
    return STREAMS.some((s) => text.includes(s));
  }

  /**
   * Whether the path is one of Leyyo's own endpoints, under `/leyyo/` below the context path;
   * compared without case and repeated slashes.
   */
  private _isInternal(path: string, contextPath: string): boolean {
    const normal = path.replaceAll(/\/{2,}/g, '/').toLowerCase();
    const context = contextPath.toLowerCase();
    if (!normal.startsWith(context)) {
      return false;
    }
    const below = normal.slice(context.length);
    return below === RESERVED_PREFIX || below.startsWith(`${RESERVED_PREFIX}/`);
  }

  /** The query of the path: a name given once is a text, given more often a list. */
  private _query(text: string): Record<string, string | string[]> {
    const query: Record<string, string | string[]> = {};
    for (const [name, value] of new URLSearchParams(text)) {
      const had = query[name];
      query[name] = had === undefined ? value : [...(Array.isArray(had) ? had : [had]), value];
    }
    return query;
  }

  /**
   * The headers of a call: the connection's request (its credentials of `auth` included), but
   * those of the upgrade, its correlation id and its cookies as `WS_LIVE_INHERITED_COOKIES` says;
   * then the message's own allowed ones over them, and the call's own correlation id.
   */
  private _headers(
    inherited: Readonly<Record<string, string>>,
    own: Readonly<Record<string, string>>,
  ): Record<string, string> {
    const correlationHeader = correlation.header?.toLowerCase();
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(inherited)) {
      if (NOT_INHERITED.has(name) || name === correlationHeader) {
        continue;
      }
      if (name === 'cookie') {
        const cookie = virtualCallHeaders.cookies(value, this._settings().inheritedCookies);
        if (cookie !== '') {
          headers[name] = cookie;
        }
        continue;
      }
      headers[name] = value;
    }
    Object.assign(headers, own);
    if (correlationHeader !== undefined && asl.correlationId !== undefined) {
      headers[correlationHeader] = asl.correlationId;
    }
    return headers;
  }

  /** The answer of a reply: its status, the result headers safe in JSON (lower case), its body. */
  private _result(reply: HttpReply): LiveHttpResponse {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(virtualCallHeaders.ofResult(replyHeaders(reply)))) {
      headers[name.toLowerCase()] = value;
    }
    if (reply.contentType !== undefined) {
      headers['content-type'] = reply.contentType;
    }
    return { status: reply.status, headers, body: reply.body ?? null };
  }

  private _settings(): LiveConfig {
    return config.isLoaded ? config.get(LiveConfig) : new LiveConfig();
  }
}
