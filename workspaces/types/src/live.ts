import type { LiveHttpMethod } from './live-http-method.ts';

/**
 * The data of an `http` message: a call of an HTTP route of the service through the socket, run
 * as the connection's caller. The message needs an `id`; its answer (`LiveHttpResponse`) carries
 * it as `replyTo`.
 *
 * ```jsonc
 * { "type": "http", "id": "7", "data": { "method": "GET", "path": "/orders-api/users/245566?expand=roles" } }
 * ```
 */
export interface LiveHttpRequest {
  method: LiveHttpMethod;
  /** The path as HTTP sees it, the context path included, with its query. */
  path: string;
  /**
   * Headers of the call, only those the service allows (`accept`, `accept-language`, the
   * conditional ones, `idempotency-key`, `prefer`, ...); never the caller's credentials, cookies,
   * host, forwarding or trace headers.
   */
  headers?: Record<string, string>;
  /** Plain JSON; never with `GET`, `HEAD` or `OPTIONS`. */
  body?: unknown;
}

/**
 * The answer of an `http` message, as HTTP gave it: the status, the result headers that are safe
 * in a JSON body (`etag`, `location`, `content-language`, ...; never `set-cookie`) and the body. An
 * error is the standard error body of HTTP with its status.
 */
export interface LiveHttpResponse {
  status: number;
  headers: Record<string, string | string[]>;
  body: unknown;
}

/**
 * The data of a `subscribe` message: the topics whose events the connection gets, of the caller's
 * own isolation (tenant) only. `since` resumes after the last position the client saw: one
 * position for every topic, or one per topic; the events after it come from a short buffer, or
 * `resync` when it no longer reaches back so far.
 */
export interface LiveSubscribe {
  topics: string[];
  since?: string | Record<string, string>;
}

/** The data of an `unsubscribe` message: the topics whose events the connection no longer gets. */
export interface LiveUnsubscribe {
  topics: string[];
}

/** The answer of `subscribe` and `unsubscribe`: the topics it applied to. */
export interface LiveTopics {
  topics: string[];
}

/** What a live event says of a record: which one, at which revision; nothing of its fields. */
export interface LiveEventData {
  id: string;
  revision: number;
}

/**
 * An event the server sends to a subscribed connection: its type is the topic
 * (`user.record-updated`), its `position` its place in the topic's stream, for `since`.
 *
 * ```jsonc
 * { "type": "user.record-updated", "data": { "id": "245566", "revision": 8 }, "position": "8@245566" }
 * ```
 */
export interface LiveEvent<T extends string = string> {
  type: T;
  data: LiveEventData;
  /** Opaque: compare it with nothing, only send it back as `since`. */
  position: string;
}

/**
 * The data of a `resync` message: the events of the topic after the client's `since` are gone, so
 * it loads its screen again.
 */
export interface LiveResync {
  topic: string;
}
