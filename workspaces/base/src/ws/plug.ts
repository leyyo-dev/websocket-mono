import type { CallRequest } from '@leyyo/core';
import type { WsAnswer, WsSendFields } from './provider.ts';
import type { WsConnection } from './server.ts';

/**
 * A connection as a plug sees it: what a handler sees, and the caller's request its messages run
 * with (`CALL_REQUEST`: the upgrade request, with the credential headers an `auth` message
 * replaced). A plug reads the request to run a call as the connection's caller; it never hands it
 * to the client.
 */
export interface WsPlugConnection extends WsConnection {
  /** The caller's request of its messages: the upgrade request with the credentials of `auth`. */
  readonly request: CallRequest;
}

/** A message of one of a plug's types, as the server hands it to the plug. */
export interface WsPlugMessage {
  /** One of the plug's `types`. */
  readonly type: string;
  readonly data: unknown;
  /** The connection that sent it. */
  readonly connection: WsPlugConnection;
  /** Whether the client asked for an answer (an `id`, an acknowledgement). */
  readonly isAsking: boolean;
  /**
   * Aborted with `ClientGoneError` of `@leyyo/server` when the client goes away while the plug
   * works on the message; never by a stop of the server. Left out by an older server.
   */
  readonly signal?: AbortSignal;
  /**
   * Answers the message: to its sender when it asked for one; an error goes out as an `error`
   * message otherwise, and data is dropped. An answer that cannot be sent is logged and answered
   * with its error, as the server does for a handler.
   */
  answer(answer: WsAnswer): void;
}

/** What the server gives a plug when it mounts. */
export interface WsPlugHost {
  /** The label of the `ws` provider, for the plug's errors. */
  readonly label: string;
  /** Whether the server has an `@OnAuthenticate` handler, so its connections can authenticate. */
  readonly hasAuthenticate: boolean;
  /**
   * The close code of a connection closed for its credentials (`WS_AUTH_CLOSE_CODE`, 1008 by
   * default).
   */
  readonly authCloseCode: number;
  /**
   * Sends a message to the connections of a room of this pod, only those that may receive it
   * (their connect handlers passed and, with `isAuthRequired`, they authenticated); never through
   * the relay. For what every pod hears itself (a topic of the hub).
   */
  deliver(room: string, type: string, data: unknown, fields?: WsSendFields): void;
}

/**
 * A message of a plug's catalog: its type and the JSON Schema of its `data`. Plain JSON, so a
 * document reads it without the plug's package (the AsyncAPI document of leyyo/doc-mono).
 */
export interface WsPlugMessageSpec {
  /** The message type: one of the plug's `types`, a topic, or a notice it sends (`resync`). */
  readonly type: string;
  /** What it is, in one line. */
  readonly summary?: string;
  /** The JSON Schema of its `data`. */
  readonly payload: Readonly<Record<string, unknown>>;
  /** The JSON Schema of the `data` of its answer, for a message the plug answers. */
  readonly reply?: Readonly<Record<string, unknown>>;
  /**
   * A type the server sends to the connections that subscribed to it (a topic of
   * `@leyyo/websocket-live`), not a notice: the server reports it as a call endpoint of its path.
   */
  readonly isTopic?: boolean;
  /**
   * More facts for the documents, plain JSON by name (`permission`, `isolation` of a topic); the
   * AsyncAPI document writes each as a property of `x-leyyo` by its name.
   */
  readonly details?: Readonly<Record<string, unknown>>;
}

/**
 * What a plug takes and sends, for the documents and the call endpoints: read by
 * `.plugs` of the `ws` provider, so a reader needs no import of the plug's package.
 */
export interface WsPlugCatalog {
  /** The messages a client sends to it, one per type of `types`, with their answers. */
  readonly takes: readonly WsPlugMessageSpec[];
  /** The messages it sends unasked: its topics (`isTopic`) and its notices. */
  readonly sends: readonly WsPlugMessageSpec[];
}

/**
 * A plug of the WebSocket server (`.ws({ plugs: [...] })`): a package that takes messages of its
 * own types, beside the handlers, such as the calls and events of `@leyyo/websocket-live`. A
 * server without plugs works as it did; nothing of a plug runs for it.
 */
export interface WsPlug {
  /** The plug's name, for errors and logs: `live`. */
  readonly name: string;
  /**
   * The message types it takes, dotted kebab-case, never a reserved one (`error`, `ping`, `pong`,
   * `auth`) nor a type of a handler or of another plug: the mount fails otherwise
   * (`leyyo.websocket.plug-type-taken`). A message of these types reaches the plug before the
   * server's own check of `isAuthRequired`; the plug decides what a connection that has not
   * authenticated gets. While an `auth` of the connection is pending, the message waits for it
   * first; when that `auth` is rejected the server refuses it (401) and the plug never sees it.
   */
  readonly types: readonly string[];
  /**
   * How long a connection whose credentials expired keeps its running messages (milliseconds),
   * read after `mount`: the server takes no new message of it, waits for those running at most
   * this long, then closes it (`WS_AUTH_CLOSE_CODE`, `credentials expired`). `0` closes it at once,
   * as a server without plugs does; the longest grace of the plugs counts.
   */
  readonly expiryGraceMs: number;
  /**
   * What it takes and sends, with the shapes of their data (`WsPlugCatalog`); without one the
   * plug's types are still reported as call endpoints, but no document describes them.
   */
  readonly catalog?: WsPlugCatalog;
  /**
   * Checks the setup and starts what the plug needs; the server calls it in `mount`, after its
   * handlers were compiled and before the provider starts.
   * @throws {DeveloperError} When the plug cannot work on this server.
   */
  mount(host: WsPlugHost): void;
  /**
   * Takes a message of one of its types, in the connection's context, as a handler's message
   * would run; it answers with `message.answer`. A rejection is logged.
   */
  receive(message: WsPlugMessage): Promise<void>;
  /** Stops what `mount` started; the server calls it when it closes, before the connections. */
  close(): Promise<void>;
}
