import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { retryTool } from '@leyyo/util-retry';
import {
  backgroundWork,
  type AnyClass,
  asl,
  callHandler,
  callLanguage,
  AUTH_CLAIMS,
  builtin,
  CALL_REQUEST,
  type BaseError,
  callEndpointTool,
  type CallEndpointInput,
  type CallRequest,
  compileHandler,
  type CompileOptions,
  container as globalContainer,
  containerOf,
  correlation,
  defineEndpoint,
  DeveloperError,
  developerWarnings,
  defineHost,
  errorHeaders,
  errorI18n,
  HandlerContext,
  type HandlerPlan,
  Injectable,
  type HandlerResult,
  healthChecks,
  type HookCall,
  HIDDEN_ERROR_NAME,
  type InvokeResult,
  lazyFqnOf,
  lazyHost,
  type LazyEntryLike,
  type LazyHost,
  type LazyHostData,
  type LazyRecord,
  lazyRecords,
  logger,
  nameOf,
  OnDrain,
  OnReady,
  OnServe,
  OnShutdown,
  pipeline,
  type PipelineSettings,
  propagation,
  provider,
  registry,
  revocationSignal,
  type RevokedCredential,
  setupError,
  stereotypes,
  toErrorResult,
  token,
  testResets,
  type StopWork,
} from '@leyyo/core';
import { wsErrorFilters } from './error-filters.ts';
import { caller, userSignOut } from '@leyyo/caller';
import { ClientGoneError, HttpServerProvider } from '@leyyo/server';
import { MESSAGE_TYPE, RESERVED_TYPES } from './constants.ts';
import { wsCall } from './ws-call.ctx.ts';
import { InvalidCredentialsMessageError } from './errors/invalid-credentials-message.error.ts';
import { MessageNotFoundError } from './errors/message-not-found.error.ts';
import { AuthWaitFullError } from './errors/auth-wait-full.error.ts';
import { PeerConnectionsFullError } from './errors/peer-connections-full.error.ts';
import { WsServerFullError } from './errors/ws-server-full.error.ts';
import { UnauthenticatedConnectionError } from './errors/unauthenticated-connection.error.ts';
import { WsRelayUnavailableError } from './errors/ws-relay-unavailable.error.ts';
import { WsServerUnavailableError } from './errors/ws-server-unavailable.error.ts';
import { wsMetrics } from './metrics.ts';
import { unsecuredHandlers } from './unsecured-handlers.ts';
import { wsApiCheck } from './ws-api-check.ts';
import { wsAttachWatch } from './attach-watch.ts';
import type { WsPlug, WsPlugHost } from './plug.ts';
import {
  WsProvider,
  type WsAnswer,
  type WsSendFields,
  type WsHandshake,
  type WsInbound,
  type WsRelay,
  type WsUpgradeSource,
  type WsRelayMessage,
  type WsSession,
  type WsRefusal,
  type WsSessions,
  type WsSocket,
} from './provider.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('WsServer'));

/** An open connection, for handlers (`ctx.get(WS_CONNECTION)`) and for sending. */
export interface WsConnection {
  /** Unique in the process. */
  readonly id: string;
  /** The upgrade request the connection came in with. */
  readonly handshake: WsHandshake;
  /** The rooms it is in. */
  readonly rooms: ReadonlySet<string>;
  /**
   * Whether an `auth` message of it passed the `@OnAuthenticate` handlers; it stays so when a
   * later `auth` is refused (the credentials taken before stay too).
   */
  readonly isAuthenticated: boolean;
  /**
   * Sends a message the client did not ask for; `fields` are more fields of its envelope
   * (`position`).
   */
  send(type: string, data: unknown, fields?: WsSendFields): void;
  /** Closes the connection; 1000 (normal) by default. */
  close(code?: number, reason?: string): void;
  /** Puts it in a room of this process, for `wsServer.toRoom`; ignored once it closed. */
  join(room: string): void;
  leave(room: string): void;
}

/**
 * The connection of the running handler, in its handler context (`ctx.get(WS_CONNECTION)`); never
 * in the async local storage, which holds only its id (`wsCall.connectionId`).
 */
export const WS_CONNECTION = token<WsConnection>(FQN.of('Connection'));

declare module '@leyyo/core' {
  interface StereotypeMap {
    'ws-controller': true;
  }
}

// The registry is global and tests load this module again; the kind is defined once.
if (!stereotypes.has('ws-controller')) {
  stereotypes.define('ws-controller', {
    description: 'A class that takes WebSocket messages',
    suffix: 'socket',
    overrides: ['service', 'host'],
  });
}

/**
 * The waits before a relay that could not start is tried again: 1 s doubled up to 30 s, spread by
 * ±20 % so the pods that lost pub/sub together do not try again together (`retryTool.delayOf` of
 * `@leyyo/util-retry`).
 */
const RELAY_RETRY = { times: 0, delayMs: 1000, maxDelayMs: 30_000, jitter: 0.2 } as const;
/** How often a message that reached only this pod is warned about at most, in milliseconds. */
const LOCAL_WARN_MS = 60_000;

/** The fields of a relayed message; any other is refused. */
const RELAY_FIELDS: readonly string[] = ['room', 'type', 'data'];

/**
 * The relayed message that closes the connections of a user on every pod; its data is the user's
 * id. The colon keeps it apart from every message type, so no application can send it by name and
 * it never reaches a browser.
 */
const DISCONNECT_USER = 'leyyo:disconnect-user';

/** The longest user id a relayed disconnect may carry. */
const MAX_USER_LENGTH = 512;

/** The longest delay of a Node.js timer; a later expiry is waited for in steps of it. */
const MAX_TIMER_MS = 2_147_483_647;

/** The longest room name a relayed message may carry. */
const MAX_ROOM_LENGTH = 256;

/** How deep the data of a relayed message may nest. */
const MAX_RELAY_DEPTH = 64;

/** Whether `value` is plain JSON (null, booleans, finite numbers, text, lists, plain objects). */
function isJson(value: unknown, depth = 0): boolean {
  if (depth > MAX_RELAY_DEPTH) {
    return false;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (Array.isArray(value)) {
    return value.every((v) => isJson(v, depth + 1));
  }
  if (typeof value !== 'object') {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.values(value).every((v) => isJson(v, depth + 1))
  );
}

const controllerDef = builtin(FQN.of('WsController'), () =>
  defineHost({
    fqn: FQN.of('WsController'),
    context: 'ws',
    stereotype: 'ws-controller',
  }),
);

const messageDef = builtin(FQN.of('OnMessage'), () =>
  defineEndpoint<string>({
    fqn: FQN.of('OnMessage'),
    context: 'ws',
    validate: (type) => {
      if (!MESSAGE_TYPE.test(type) || RESERVED_TYPES.includes(type)) {
        throw setupError(
          'leyyo.websocket.invalid-type',
          `A message type is dotted kebab-case such as 'orders.create', and never ${RESERVED_TYPES.join(', ')}: '${type}'`,
          {
            type,
            reserved: RESERVED_TYPES,
            hint: 'A message type is the event name a client sends and answers carry; it is dotted kebab-case, and the server keeps error, ping, pong and auth for itself.',
            fix: "Name the message in dotted kebab-case: @OnMessage('orders.create').",
          },
        );
      }
    },
  }),
);

const connectDef = builtin(FQN.of('OnConnect'), () =>
  defineEndpoint({ fqn: FQN.of('OnConnect'), context: 'ws' }),
);

const authenticateDef = builtin(FQN.of('OnAuthenticate'), () =>
  defineEndpoint({ fqn: FQN.of('OnAuthenticate'), context: 'ws' }),
);

const disconnectDef = builtin(FQN.of('OnDisconnect'), () =>
  defineEndpoint({ fqn: FQN.of('OnDisconnect'), context: 'ws' }),
);

/** A class whose methods take WebSocket messages (`@OnMessage`). Controllers are injectable. */
export const WsController = controllerDef.factory(() => controllerDef.decorate());

/** Takes the messages of a type, e.g. `@OnMessage('orders.create')`; its result is the answer. */
export const OnMessage = messageDef.factory((type: string) => messageDef.decorate(type));

/**
 * Runs when a connection opens, in the connection's context: values it sets (the user) reach
 * every message of the connection. An error closes the connection (1008).
 */
export const OnConnect = connectDef.factory(() => connectDef.decorate());

/**
 * Verifies an `auth` message and runs once it passed, in the connection's context: the
 * application puts its security middleware on it (`@Authenticate()` of `@leyyo/security`), which
 * reads the message's credentials as `CALL_REQUEST`. When every handler passes, the credentials
 * replace those of the connection, the connection is authenticated (`isAuthenticated`) and the
 * message is answered with `true`; the first error is the answer otherwise, and the connection
 * keeps what it had. Values a handler sets (the user) reach every later message. It runs again for
 * each `auth` (a new token before the old one expires); `ctx.get(WS_CONNECTION).isAuthenticated`
 * tells whether the connection had authenticated before. When the verified claims (`AUTH_CLAIMS`)
 * carry `exp`, the connection is closed then (`WS_AUTH_CLOSE_CODE`, 1008 by default), unless a later `auth` brought new
 * credentials. Without such a handler the server takes no `auth` message.
 */
export const OnAuthenticate = authenticateDef.factory(() => authenticateDef.decorate());

/** Runs when a connection closed, by either side. */
export const OnDisconnect = disconnectDef.factory(() => disconnectDef.decorate());

/** The compiled handler of a message type. */
interface Handled {
  readonly plan: HandlerPlan;
  /**
   * The developer error the handler is closed with (no security, `unsecuredHandlers`); every
   * message of its type is answered with it.
   */
  readonly closed?: DeveloperError;
}

/**
 * The handler of a message type, and the marker of its call endpoint: compiled at start (`plan`),
 * or of a lazy controller (`lazy`), compiled when its class loads.
 */
interface Mounted extends Partial<Handled> {
  /** The lazy controller that takes the type; its class loads on the first message of its types. */
  readonly lazy?: LazyController;
  /** Marks the type used: its first message reports it observed (`callEndpointTool`). */
  readonly observe: () => void;
}

/** Options of `wsServer.lazy`, read at start without importing the controller's class. */
export interface WsLazyOptions {
  /**
   * The message types its `@OnMessage` methods take, routed to it from the start; the class takes
   * exactly these.
   */
  readonly types: readonly string[];
}

/**
 * A lazy controller, its class loaded on the first message of its types: declared with
 * `wsServer.lazy`, or a class of `@Lazy()` known by the record `leyyo extract` wrote of it.
 */
interface LazyController {
  readonly options: WsLazyOptions;
  readonly host: LazyHost<ReadonlyMap<string, Handled>>;
  /** Declared by a record (`@Lazy()`): its class keeps the declaration, compared at its load. */
  readonly isRecorded: boolean;
  /** The compile options of `mount`, which the load of the class uses. */
  compile: CompileOptions;
  /** Whether the connections are secured as a whole (`unsecuredHandlers`), known at `mount`. */
  isConnectionSecured: boolean;
}

/** The kind of the records of `@Lazy()` controllers (`lazyRecords.of`), as `leyyo extract` writes it. */
const LAZY_KIND = 'ws-controller';

/** A marker that marks nothing, until the server reports its endpoints. */
const noop = (): void => undefined;

/** Runs `fn` in the context of a connection. */
type Within = (fn: () => Promise<void>) => Promise<void>;

/** The rooms of this process and their connections. */
class Rooms<C> {
  private readonly _members = new Map<string, Set<C>>();

  /** The connections of a room. */
  of(room: string): Iterable<C> {
    return this._members.get(room) ?? [];
  }

  add(room: string, connection: C): void {
    let members = this._members.get(room);
    if (members === undefined) {
      members = new Set();
      this._members.set(room, members);
    }
    members.add(connection);
  }

  remove(room: string, connection: C): void {
    const members = this._members.get(room);
    members?.delete(connection);
    if (members?.size === 0) {
      this._members.delete(room);
    }
  }
}

/** What settles a message that waited for a pending `auth`. */
type AuthWaitOutcome = 'go' | 'refuse' | 'drop';

/**
 * The messages of a connection that came while its `auth` was being verified, in arrival order,
 * and the `auth` messages still running. It exists only from the first `auth` of a connection
 * that has not authenticated until that settles (or the connection closes).
 */
interface AuthWait {
  /** The `auth` messages whose handlers run now. */
  pending: number;
  /** The bytes of data the waiting messages hold together. */
  bytes: number;
  /** Settles a waiting message, each in the context of its own message. */
  readonly waiters: ((outcome: AuthWaitOutcome) => void)[];
}

/** A connection with what the server keeps of it. */
/** A handler or a plug that works for a connection: told when the client goes away. */
interface RunningCall {
  abort(reason: BaseError): void;
}

/** What a connection belongs to, and ends with. */
type EndKind = 'user' | RevokedCredential['kind'];

class Connection implements WsConnection {
  /** What runs for it now: its calls end when the client goes away. */
  private readonly _calls = new Set<RunningCall>();
  /** Why its calls end, once the client went away. */
  private _goneError: ClientGoneError | undefined;
  readonly rooms = new Set<string>();
  /** Settles once the connect handlers ran; `false` when one failed. */
  ready: Promise<boolean> = Promise.resolve(true);
  /** Whether its connect handlers all passed: only then do sends and broadcasts reach it. */
  isReady = false;
  /** Whether the socket closed: it never joins a room again. */
  isClosed = false;
  /**
   * Whether this side closed it: no message is taken any more, though the socket still delivers
   * what the client sends until its close handshake ends (up to 30 s with `ws`).
   */
  isClosing = false;
  /** Whether an `auth` message passed the `@OnAuthenticate` handlers. */
  isAuthenticated = false;
  /**
   * The messages that wait for its pending `auth`; `undefined` (nothing kept, nothing checked
   * beyond this one field) on a connection that authenticated or has no `auth` running.
   */
  authWait: AuthWait | undefined;
  /** Closes it when it has not authenticated in time (`authTimeoutMs`). */
  authTimer: NodeJS.Timeout | undefined;
  /** Closes it when its credentials expire (`exp` of their claims). */
  expiryTimer: NodeJS.Timeout | undefined;
  /** Its messages whose handlers run now. */
  inFlight = 0;
  /** When its window of `messageRate` started, in ms of `Date.now()`. */
  windowStartedAt = 0;
  /** Its messages in the current window of `messageRate`. */
  windowCount = 0;
  /**
   * Whether its credentials expired while a plug keeps its running messages (`expiryGraceMs`):
   * no new message is taken, and it closes once they ended or the grace is over.
   */
  isExpiring = false;
  /**
   * The user it belongs to: `caller.userId` after its last connect handler, `auth` or message that
   * knew one.
   */
  userId: string | undefined;
  /** The session it was opened with (`caller.sessionId`), taken with the user. */
  sessionId: string | undefined;
  /** The token it was opened with, the `jti` of its last verified claims. */
  tokenId: string | undefined;
  /**
   * The users signed out and the sessions and tokens revoked while its handlers ran (`endKey`): one
   * of them may still name such a one, verified a moment before. Kept only while something runs.
   */
  ended: Set<string> | undefined;
  /** Called when its last running message ended, while it is expiring. */
  onIdle: (() => void) | undefined;
  /**
   * The caller's request of its messages (`CALL_REQUEST`): the upgrade request, with the
   * credential headers an `auth` message replaced.
   */
  request: CallRequest;

  constructor(
    readonly id: string,
    readonly handshake: WsHandshake,
    readonly socket: WsSocket,
    private readonly _rooms: Rooms<Connection>,
  ) {
    this.request = handshake;
  }

  send(type: string, data: unknown, fields?: WsSendFields): void {
    if (fields === undefined) {
      this.socket.send(type, data);
    } else {
      this.socket.send(type, data, fields);
    }
  }

  close(code?: number, reason?: string): void {
    this.isClosing = true;
    this.socket.close(code, reason);
  }

  /** Tells `call` when the client goes away, at once when it did; `release` ends it. */
  follow(call: RunningCall): void {
    if (this._goneError === undefined) {
      this._calls.add(call);
    } else {
      call.abort(this._goneError);
    }
  }

  /** `call` ended: nothing reaches it any more. */
  release(call: RunningCall): void {
    this._calls.delete(call);
  }

  /** The client went away: ends the outgoing calls of what runs for it. */
  abandon(): void {
    this._goneError = new ClientGoneError();
    for (const call of this._calls) {
      call.abort(this._goneError);
    }
    this._calls.clear();
  }

  join(room: string): void {
    if (this.isClosed) {
      return;
    }
    this.rooms.add(room);
    this._rooms.add(room, this);
  }

  leave(room: string): void {
    this.rooms.delete(room);
    this._rooms.remove(room, this);
  }
}

/**
 * The WebSocket side of the application: at startup it finds the controllers, compiles their
 * handlers once and hands the upgrades to the `ws` provider; for each connection and message it
 * opens the context, runs the handlers and sends their answers.
 */
export interface WsServer extends WsSessions {
  /** The message types mounted so far. */
  readonly types: readonly string[];

  /** The number of open connections of this process. */
  readonly size: number;

  /**
   * Compiles the handlers of the controllers (`controllers`, or else every `@WsController` class
   * of `container`, the global one by default) and starts the attached `ws` provider on the
   * upgrades of its path. The lifecycle does it when the application gets ready, with the
   * container of the application, so an application with its own `classes` mounts only its own;
   * its lazy controllers load into that container too.
   * @throws {DeveloperError} `leyyo.websocket.no-server`, `leyyo.websocket.no-http-server`,
   * `leyyo.websocket.duplicate-message`, `leyyo.websocket.no-authenticate`, the
   * `leyyo.websocket.contract-*` errors of a controller that does not serve its `@WsApi`,
   * `leyyo.http.upgrade-unsupported`, and the errors of `compileHandler`; for a lazy controller
   * `leyyo.websocket.lazy-without-unit` when no unit lists its FQN, and
   * `leyyo.websocket.lazy-lifecycle-handler` for its class imported before the start with an
   * `@OnConnect`, `@OnAuthenticate` or `@OnDisconnect` method.
   */
  mount(
    options?: CompileOptions & { readonly controllers?: readonly AnyClass[] },
  ): WsProvider | undefined;

  /**
   * Declares a lazy controller: a controller known by the FQN of its class (or its `lazyEntry`
   * handle), whose message types are routed to it from the start, while its file is imported only
   * when the first message of one of them comes. The server listens for upgrades from the start as
   * always. The FQN is an entry of a unit (`defineUnit` of `@leyyo/core`), loaded through the
   * catalog into the application's container; the class has `@Fqn(fqn)`, `@WsController()` and an
   * `@OnMessage` method for each declared type, and no `@OnConnect`, `@OnAuthenticate` or
   * `@OnDisconnect` (they run for every connection, so they are known at start). A load that fails
   * answers that message with the error, as a failing handler does (a hidden 500, logged); the
   * connection stays open and the next message loads again. A class mounted with `@WsController`
   * alone stays eager. Called before the application starts (where the units are defined).
   * ```ts
   * wsServer.lazy('velo.reports.ReportSocket', { types: ['reports.build'] });
   * ```
   * @throws {DeveloperError} `leyyo.websocket.invalid-controller` for a malformed FQN,
   * `leyyo.websocket.no-types`, `leyyo.websocket.invalid-type`,
   * `leyyo.websocket.duplicate-controller` for an FQN declared already,
   * `leyyo.websocket.lazy-after-start` once the server was mounted.
   */
  lazy(entry: LazyEntryLike, options: WsLazyOptions): void;

  /** Takes a new connection of the provider; the provider calls it. */
  open(socket: WsSocket, handshake: WsHandshake): WsSession;

  /**
   * Starts the relay of the mounted provider, when it has one; the lifecycle does it right after
   * `mount`. A relay that cannot start (its pub/sub connection is down) is logged and tried again
   * in the background with a growing wait (1 s doubled up to 30 s) until it starts or the server
   * closes; meanwhile broadcasts and room messages reach only this pod, with a warning at most once
   * a minute.
   * @throws {DeveloperError} When the relay is set up wrong (its `start` throws one); it is not
   * tried again.
   */
  connectRelay(signal?: AbortSignal): Promise<void>;

  /**
   * Throws when this pod cannot serve WebSocket clients fully; the health check of
   * `WsServerHost` runs it.
   * @throws {WsServerUnavailableError} when no provider is mounted or the server is closing.
   * @throws {WsRelayUnavailableError} when the provider has a relay that has not started (yet):
   * broadcasts and room messages reach only this pod meanwhile.
   */
  assertReady(server: string): void;

  /**
   * Sends to one connection of this process; `false` when it is not open here, its connect
   * handlers have not passed (yet), or it has not authenticated while the server requires it
   * (`isAuthRequired`). A connection lives on one pod: to reach a user on any pod, send to a room
   * the user's connections join.
   */
  send(connectionId: string, type: string, data: unknown): boolean;

  /** Sends to every connection: of every pod through the relay, of this process without one. */
  broadcast(type: string, data: unknown): Promise<void>;

  /** Sends to the connections of a room: of every pod through the relay, of this process without one. */
  toRoom(room: string, type: string, data: unknown): Promise<void>;

  /**
   * Closes every connection of a user (`WS_AUTH_CLOSE_CODE`, `signed out`): of every pod through
   * the relay, of this process without one. A connection belongs to the `caller.userId` its connect
   * handlers, its last `auth` or a message of it set. Answers how many this pod closed; the other
   * pods do not report theirs. `userSignOut.everywhere(userId)` of `@leyyo/caller` calls it after
   * it ended the sessions; call that one, or the client only connects again.
   * @throws {WsRelayUnavailableError} when the provider has a relay that has not started: the
   * connections of this pod are closed, those of the others may not be. Call it again.
   */
  disconnectUser(userId: string): Promise<number>;

  /**
   * Stops the relay, stops taking messages, waits for the message handlers still running, closes
   * the open connections (1001, going away), waits for their `@OnDisconnect` handlers and stops
   * the provider. The waits share one bound, `drainTimeoutMs` of the provider (10 s by default);
   * work still running after it is logged and left behind. A relay or a connection that
   * fails to close is logged, and the rest still closes. A close called from a handler (a message,
   * connect or disconnect handler) waits for every other one, never for the handler itself, which
   * waits for the close.
   */
  close(timeoutMs?: number): Promise<void>;

  /** Forgets the handlers and the connections. Only for tests. */
  $testReset(): void;
}

/** Whether a handler runs a security middleware. */
const isSecured = (plan: Pick<HandlerPlan, 'middleware'>): boolean =>
  plan.middleware.some((m) => m.def.tags.includes('security'));

class WsServerImpl implements WsServer {
  private _provider: WsProvider | undefined;
  private _removeUpgrades: (() => void) | undefined;
  /** The full path the provider was started on, context path included. */
  private _path = '';
  private _messages = new Map<string, Mounted>();
  /** Marks the path used: the first connection reports it observed (`callEndpointTool`). */
  private _observePath: () => void = noop;
  private _connects: HandlerPlan[] = [];
  private _authenticates: HandlerPlan[] = [];
  private _disconnects: HandlerPlan[] = [];
  /** Whether a connection must authenticate before anything else (`isAuthRequired`). */
  private _isAuthRequired = false;
  /**
   * Whether handlers are secured one by one while a connection that never authenticated gets the
   * broadcasts too; the first broadcast warns of it, once.
   */
  private _isBroadcastOpen = false;
  /** How long a connection has to authenticate; `0` without end (`authTimeoutMs`). */
  private _authTimeoutMs = 0;
  /** The messages of one connection that may wait for its pending `auth` (`maxAuthWaitMessages`). */
  private _maxAuthWaitMessages = 16;
  /** The bytes of data they may hold together (`maxAuthWaitBytes`). */
  private _maxAuthWaitBytes = 1_048_576;
  private _connections = new Map<string, Connection>();
  /** The open connections of each address (`peer`), counted for `maxConnectionsPerPeer`. */
  private _peers = new Map<string, number>();
  private _rooms = new Rooms<Connection>();
  /** The relay that was started, until the server closes. */
  private _relay: WsRelay | undefined;
  /** Fences pending relay starts and callbacks from before close. */
  private _relayEpoch = 0;
  private _relayStarting:
    | { readonly epoch: number; readonly done: Promise<void>; readonly controller: AbortController }
    | undefined;
  /** The next try to start the relay, while one waits. */
  private _relayRetry: StopWork | undefined;
  /** Tries to start the relay that failed in a row: the wait before the next one grows with them. */
  private _relayFailures = 0;
  /** When a message that reached only this pod (the relay not started) was warned about last. */
  private _localWarnedAt = 0;
  /** The application's middleware, which a message without a handler runs too. */
  private _pipeline: PipelineSettings = pipeline;
  /** The handlers running now (connect, message, disconnect); `close` waits for them. */
  private _running = new Set<Promise<unknown>>();
  /**
   * The handler a piece of code runs in (a marker per tracked task), so a `close` called from a
   * handler never waits for that handler itself, which waits for the close.
   */
  private readonly _own = new AsyncLocalStorage<object>();
  /** The tracked task of each marker of `_own`. */
  private _owners = new WeakMap<object, Promise<unknown>>();
  /** Whether `close` runs: messages are dropped and new connections closed. */
  private _isClosing = false;
  /** The plugs of the mounted provider, by the message types they take. */
  private _plugTypes = new Map<string, WsPlug>();
  /** The plugs mounted, in their order; `close` closes them. */
  private _plugs: WsPlug[] = [];
  /** The markers of the plugs' call endpoints (their types and topics), by type. */
  private _plugObservers = new Map<string, () => void>();
  /** How long an expired connection keeps its running messages: the longest grace of the plugs. */
  private _expiryGraceMs = 0;
  /** The close code of a connection closed for its credentials (`WS_AUTH_CLOSE_CODE`). */
  private _authCloseCode = 1008;
  /** The lazy controllers declared (`lazy`), by FQN; mounted with the others. */
  private _lazy = new Map<string, LazyController>();
  /** Whether `mount` ran; a lazy controller declared later would never be routed to. */
  private _isMounted = false;

  constructor() {
    // A hub attached after the mount reads the path and the types again; without one nothing is
    // read. The provider is set once the server reported, and gone when it closed.
    callEndpointTool.registerSource('websocket', 'server', () =>
      this._provider === undefined ? [] : this._endpointsOf(this._provider.library),
    );
  }

  get types(): readonly string[] {
    return [...this._messages.keys()];
  }

  get size(): number {
    return this._connections.size;
  }

  lazy(entry: LazyEntryLike, options: WsLazyOptions): void {
    const host = this._lazyHost(entry);
    const fqn = host.fqn;
    if (options.types.length === 0) {
      throw new DeveloperError(
        'leyyo.websocket.no-types',
        'wsServer.lazy takes at least one type',
        {
          controller: fqn,
          hint: 'A lazy controller is routed the message types it declares from the start, before its class is loaded; without one it would never run.',
          fix: `wsServer.lazy('${fqn}', { types: ['reports.build'] }).`,
        },
      );
    }
    for (const type of options.types) {
      if (!MESSAGE_TYPE.test(type) || RESERVED_TYPES.includes(type)) {
        throw setupError(
          'leyyo.websocket.invalid-type',
          `A message type is dotted kebab-case such as 'orders.create', and never ${RESERVED_TYPES.join(', ')}: '${type}'`,
          {
            controller: fqn,
            type,
            reserved: RESERVED_TYPES,
            hint: 'A message type is the event name a client sends and answers carry; it is dotted kebab-case, and the server keeps error, ping, pong and auth for itself.',
            fix: `Name the message in dotted kebab-case: wsServer.lazy('${fqn}', { types: ['orders.create'] }).`,
          },
        );
      }
    }
    if (this._isMounted) {
      throw new DeveloperError(
        'leyyo.websocket.lazy-after-start',
        `The lazy controller ${fqn} is declared after the WebSocket server was mounted`,
        {
          controller: fqn,
          hint: 'The message types are routed once, when the server mounts at startup; a controller declared later would never get a message.',
          fix: `Call wsServer.lazy('${fqn}', { ... }) where the units are defined, before the application starts.`,
        },
      );
    }
    if (this._lazy.has(fqn)) {
      throw new DeveloperError(
        'leyyo.websocket.duplicate-controller',
        `The lazy controller ${fqn} is declared twice`,
        {
          controller: fqn,
          hint: 'A lazy controller is known by its FQN and routed its types once, so it is declared once.',
          fix: `Declare ${fqn} once with wsServer.lazy('${fqn}', { ... }), with all its types.`,
        },
      );
    }
    this._lazy.set(fqn, {
      options,
      host,
      isRecorded: false,
      compile: {},
      isConnectionSecured: false,
    });
  }

  mount(
    options: CompileOptions & { readonly controllers?: readonly AnyClass[] } = {},
  ): WsProvider | undefined {
    this._isMounted = true;
    const records = this._records();
    const given =
      options.controllers ?? (options.container ?? globalContainer).classesBy(controllerDef);
    const controllers = given.filter((cls) => {
      const fqn = nameOf(cls);
      if (records.delete(fqn)) {
        // A class of `@Lazy()` loaded at start (core warns of it, unless `LEYYO_LAZY=off`) is
        // mounted as an eager one, from its class; its record is only compared with the class.
        lazyRecords.verify(fqn, this._recordDataOf(cls));
        return true;
      }
      if (!this._lazy.has(fqn)) {
        return true;
      }
      // A lazy controller's class imported before the start (by other code): its declaration is
      // still the lazy one, and it is compiled when its first message comes.
      this._checkLazyClass(cls, fqn);
      return false;
    });
    // The classes of `@Lazy()` not loaded: routed from their records, importing nothing.
    for (const record of records.values()) {
      this._lazy.set(record.fqn, this._fromRecord(record));
    }
    const ws = provider.find(WsProvider);
    if (ws === undefined) {
      if (controllers.length > 0 || this._lazy.size > 0) {
        throw setupError(
          'leyyo.websocket.no-server',
          'There are WebSocket controllers but no WebSocket server; attach one, e.g. WsLibProvider.create().attach()',
          {
            controllers: [...controllers.map((c) => c.name), ...this._lazy.keys()],
            hint: 'WebSocket controllers are served by a ws provider; without one their handlers are never reached.',
            fix: "Attach a ws provider at startup:\nWsLibProvider.create().ws({ path: '/ws' }).attach(); // @leyyo/websocket-ws\nSocketIoProvider.create().ws({ path: '/ws' }).attach(); // @leyyo/websocket-socketio",
          },
        );
      }
      return undefined;
    }
    const http = provider.find(HttpServerProvider);
    if (http === undefined) {
      throw setupError(
        'leyyo.websocket.no-http-server',
        `The WebSocket server ${ws.label} runs on the port of an HTTP server; attach one`,
        {
          provider: ws.label,
          hint: 'A WebSocket server takes the upgrades of an HTTP server and shares its port and context path.',
          fix: "Attach an HTTP server before the ws provider, e.g. NodeHttpProvider.create().http({ port: 8040, contextPath: 'orders-api' }).attach();",
        },
      );
    }
    const compile = { ...options, joinScope: true };
    this._pipeline = options.pipeline ?? pipeline;
    const where = new Map<string, string>();
    const authHandlers: { readonly cls: AnyClass; readonly member: string }[] = [];
    const handlers: { readonly type: string; readonly cls: AnyClass; readonly member: string }[] =
      [];
    for (const cls of controllers) {
      // A controller that serves a message contract serves all of it, as declared.
      wsApiCheck.check(cls, messageDef);
      for (const entry of registry.decoratorsOf(cls, { def: messageDef })) {
        const member = entry.member ?? '';
        const type = entry.options as string;
        const target = `${cls.name}.${member}`;
        const other = where.get(type);
        if (other !== undefined) {
          throw setupError(
            'leyyo.websocket.duplicate-message',
            `The message ${type} is taken by both ${other} and ${target}`,
            {
              type,
              targets: [other, target],
              hint: 'A message type is routed to one handler; two handlers of the same type would leave it unclear which one answers.',
              fix: `Keep @OnMessage('${type}') on one of ${other} and ${target}, and give the other a type of its own.`,
            },
          );
        }
        where.set(type, target);
        this._messages.set(type, { plan: compileHandler(cls, member, compile), observe: noop });
        handlers.push({ type, cls, member });
      }
      for (const entry of registry.decoratorsOf(cls, { def: connectDef })) {
        this._connects.push(compileHandler(cls, entry.member ?? '', compile));
      }
      for (const entry of registry.decoratorsOf(cls, { def: authenticateDef })) {
        this._authenticates.push(compileHandler(cls, entry.member ?? '', compile));
        authHandlers.push({ cls, member: entry.member ?? '' });
      }
      for (const entry of registry.decoratorsOf(cls, { def: disconnectDef })) {
        this._disconnects.push(compileHandler(cls, entry.member ?? '', compile));
      }
    }
    for (const [fqn, declared] of this._lazy) {
      declared.host.check();
      declared.compile = compile;
      for (const type of declared.options.types) {
        const other = where.get(type);
        if (other !== undefined) {
          throw setupError(
            'leyyo.websocket.duplicate-message',
            `The message ${type} is taken by both ${other} and ${fqn}`,
            {
              type,
              targets: [other, fqn],
              hint: 'A message type is routed to one handler; two handlers of the same type would leave it unclear which one answers.',
              fix: `Keep '${type}' on one of ${other} and ${fqn}, and give the other a type of its own.`,
            },
          );
        }
        where.set(type, fqn);
        this._messages.set(type, { lazy: declared, observe: noop });
      }
    }
    // Required by default; a server with nothing to authenticate with is public unless stated.
    const isPublic = this._authenticates.length === 0 && !ws.isAuthStated;
    this._isAuthRequired = !isPublic && ws.isAuthRequired;
    this._authTimeoutMs = isPublic ? 0 : ws.authTimeoutMs;
    this._maxAuthWaitMessages = ws.maxAuthWaitMessages;
    this._maxAuthWaitBytes = ws.maxAuthWaitBytes;
    if ((this._isAuthRequired || this._authTimeoutMs > 0) && this._authenticates.length === 0) {
      throw setupError(
        'leyyo.websocket.no-authenticate',
        `The WebSocket server ${ws.label} requires connections to authenticate, but no @OnAuthenticate handler verifies them`,
        {
          provider: ws.label,
          isAuthRequired: this._isAuthRequired,
          authTimeoutMs: this._authTimeoutMs,
          hint: 'A connection authenticates with an auth message, which the @OnAuthenticate handlers verify; without one no connection could ever authenticate.',
          fix: 'Add a verifying handler to a WebSocket controller:\n@OnAuthenticate() @Authenticate() authenticated(): void {}\nor turn isAuthRequired and authTimeoutMs (WS_IS_AUTH_REQUIRED, WS_AUTH_TIMEOUT_MS) off.',
        },
      );
    }
    // Connections that are authenticated as they open, or must authenticate with a handler that
    // checks something, secure every message.
    const isSecuredOnOpen = this._connects.some(isSecured);
    const isConnectionSecured =
      isSecuredOnOpen ||
      (this._isAuthRequired &&
        (this._authenticates.some(isSecured) || unsecuredHandlers.isAuthTrusted(authHandlers)));
    this._isBroadcastOpen =
      !this._isAuthRequired &&
      !isSecuredOnOpen &&
      (this._authenticates.length > 0 ||
        [...this._messages.values()].some((m) => m.plan !== undefined && isSecured(m.plan)));
    for (const declared of this._lazy.values()) {
      declared.isConnectionSecured = isConnectionSecured;
    }
    for (const { type, cls, member } of handlers) {
      const mounted = this._messages.get(type);
      if (mounted?.plan !== undefined) {
        const closed = unsecuredHandlers.check({
          cls,
          member,
          type,
          plan: mounted.plan,
          isConnectionSecured,
        });
        if (closed !== undefined) {
          this._messages.set(type, { ...mounted, closed });
        }
      }
    }
    this._authCloseCode = ws.authCloseCode;
    this._mountPlugs(ws);
    this._path = `${http.contextPath}${ws.path}`;
    this._report(ws.library);
    this._provider = ws;
    const registrations: (() => void)[] = [];
    let accepting = false;
    this._removeUpgrades = () => {
      accepting = false;
      for (const remove of registrations.splice(0).reverse()) {
        try {
          remove();
        } catch (error) {
          log.error('websocket upgrade registration failed to close', error, { provider: ws.name });
        }
      }
    };
    const target: WsUpgradeSource = http;
    const source: { -readonly [K in keyof WsUpgradeSource]: WsUpgradeSource[K] } = {
      addUpgrade: (upgrade) => {
        const remove = target.addUpgrade({
          ...upgrade,
          handle: (request, socket, head) => {
            if (accepting && !this._isClosing) {
              upgrade.handle(request, socket, head);
            } else {
              socket.destroy();
            }
          },
        });
        if (typeof remove === 'function') {
          registrations.push(remove as () => void);
        }
      },
    };
    const addRawPath = target.addRawPath?.bind(target);
    if (addRawPath !== undefined) {
      source.addRawPath = (raw) => {
        const remove = addRawPath({
          ...raw,
          handle: (request, response) => {
            if (accepting && !this._isClosing) {
              return raw.handle(request, response);
            }
            // As a server that is going away answers: the client tries another pod.
            response.writeHead(503, { Connection: 'close', 'Content-Length': '0' });
            response.end();
            return undefined;
          },
        });
        if (typeof remove === 'function') {
          registrations.push(remove as () => void);
        }
      };
    }
    try {
      ws.start(source, this._path, this);
      accepting = true;
    } catch (error) {
      this._detachUpgrades();
      throw error;
    }
    log.info('websocket server mounted', {
      provider: ws.label,
      path: this._path,
      types: this._messages.size,
    });
    return ws;
  }

  async authorize(handshake: WsHandshake): Promise<WsRefusal | undefined> {
    if (this._isClosing) {
      // Refused by `open` with 1001; no security runs for a server that is going away.
      return undefined;
    }
    const full = this._fullFor(handshake.peer, 1);
    if (full !== undefined) {
      const result = toErrorResult(full);
      if (!result.ok) {
        return {
          status: result.status,
          headers: errorHeaders.of(full) ?? {},
          body: result.body,
        };
      }
    }
    for (const plan of this._connects) {
      const refused = await plan.authorize((ctx) => {
        ctx.setLocal(CALL_REQUEST, handshake);
      });
      if (refused !== undefined) {
        if (refused.status >= 500) {
          log.error('websocket upgrade security failed', refused.error);
        }
        return {
          status: refused.status,
          headers: errorHeaders.of(refused.error) ?? {},
          body: refused.body,
        };
      }
    }
    return undefined;
  }

  open(socket: WsSocket, handshake: WsHandshake): WsSession {
    this._observePath();
    const connection = new Connection(randomUUID(), handshake, socket, this._rooms);
    this._connections.set(connection.id, connection);
    this._countPeer(handshake.peer, 1);
    // The provider's name: bounded, and the same on every pod.
    const server = this._provider?.name ?? 'main';
    wsMetrics.opened(server);
    const given = correlation.fromHeaders(handshake.headers);
    // The connection's context lives as long as the connection: its events come from the
    // library's emitters, so they enter it through a bound function.
    const within: Within = asl.run(
      'ws',
      () => {
        // The mounted path, not the request's: Socket.IO clients add a trailing slash.
        wsCall.setAll({ path: this._path, connectionId: connection.id });
        // The connection's path names it; each message names itself by its type.
        callHandler.set('source', this._path);
        // The trace context, and the fields the client's side propagated (W3C baggage) for the
        // whole connection only from a trusted caller: `isBaggageTrusted` of the server when set,
        // else `PROPAGATION_TRUSTED_KINDS` of @leyyo/core.
        propagation.fromInbound(handshake.headers, { trusted: this._provider?.isBaggageTrusted });
        return asl.bind((fn: () => Promise<void>) => fn());
      },
      given === undefined ? {} : { correlationId: given },
    );
    if (this._isClosing) {
      // The server is going away: no handler of a connection that came in too late.
      connection.ready = Promise.resolve(false);
      connection.close(1001, 'going away');
    } else if (this._fullFor(handshake.peer, 0) !== undefined) {
      // Upgrades authorized at the same moment: the limit had room for one of them only.
      connection.ready = Promise.resolve(false);
      connection.close(1013, 'too many connections');
    } else {
      connection.ready = this._trackOwn(within, (own) => this._connect(connection, own));
      if (this._authTimeoutMs > 0) {
        connection.authTimer = setTimeout(() => {
          if (!connection.isAuthenticated && !connection.isClosed) {
            // The messages that waited for a pending auth get their refusal before the close.
            this._releaseAuthWait(connection, 'refuse');
            connection.close(this._authCloseCode, 'authentication timeout');
          }
        }, this._authTimeoutMs);
        connection.authTimer.unref();
      }
    }
    const maxInFlight = this._provider?.maxMessagesInFlight ?? 32;
    const rate = this._provider?.messageRate;
    return {
      receive: (message) => {
        if (this._isClosing || connection.isExpiring || connection.isClosing) {
          // The connection is closing (1001, its credentials, a limit, a handler that closed it)
          // or about to; no handler starts any more.
          return;
        }
        if (connection.inFlight >= maxInFlight) {
          connection.close(1008, 'too many messages in flight');
          return;
        }
        if (rate !== undefined) {
          const now = Date.now();
          if (now - connection.windowStartedAt >= rate.windowMs) {
            connection.windowStartedAt = now;
            connection.windowCount = 0;
          }
          connection.windowCount += 1;
          if (connection.windowCount > rate.limit) {
            connection.close(1008, 'too many messages');
            return;
          }
        }
        connection.inFlight += 1;
        void this._trackOwn(within, (own) =>
          own(async () => {
            try {
              if ((await connection.ready) && !connection.isClosing) {
                await this._receive(connection, message);
              }
            } finally {
              connection.inFlight -= 1;
              if (connection.inFlight === 0) {
                connection.ended = undefined;
                connection.onIdle?.();
              }
            }
          }),
        ).catch((e: unknown) => {
          // Never an unhandled rejection: it would end the process.
          log.error('websocket message failed', e);
        });
      },
      closed: () => {
        connection.isClosed = true;
        connection.isReady = false;
        if (!connection.isClosing) {
          // The client left. A close of this side (a stop: 1001) cuts no call of a handler: a deploy
          // must not end a payment in flight.
          connection.abandon();
        }
        // Nothing of a closed connection is kept: its waiting messages end without an answer.
        this._releaseAuthWait(connection, 'drop');
        clearTimeout(connection.authTimer);
        clearTimeout(connection.expiryTimer);
        if (this._connections.delete(connection.id)) {
          wsMetrics.closed(server);
          this._countPeer(handshake.peer, -1);
        }
        for (const room of connection.rooms) {
          this._rooms.remove(room, connection);
        }
        void this._trackOwn(within, (own) =>
          own(async () => {
            await connection.ready;
            for (const plan of this._disconnects) {
              this._logFailure(await plan.invoke(undefined, localOf(connection)));
            }
          }),
        ).catch((e: unknown) => {
          // Never an unhandled rejection: it would end the process.
          log.error('websocket disconnect failed', e);
        });
      },
    };
  }

  async connectRelay(signal?: AbortSignal): Promise<void> {
    const ws = this._provider;
    const relay = ws?.relay;
    if (
      ws === undefined ||
      relay === undefined ||
      this._isClosing ||
      signal?.aborted === true ||
      this._relay !== undefined ||
      this._relayRetry !== undefined
    ) {
      return;
    }
    const epoch = this._relayEpoch;
    const pending = this._relayStarting;
    if (pending !== undefined) {
      await pending.done;
      if (pending.epoch !== epoch && this._relayEpoch === epoch) {
        await this.connectRelay(signal);
      }
      return;
    }
    const controller = new AbortController();
    const startup =
      signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal]);
    const current = (): boolean =>
      this._relayEpoch === epoch && !startup.aborted && !this._isClosing && this._provider === ws;
    const done = Promise.resolve()
      .then(async () => {
        if (!current()) {
          return;
        }
        try {
          await this._startRelay(relay, current, startup);
        } catch (e) {
          if (!current()) {
            await this._stopRelay(relay, Date.now() + ws.drainTimeoutMs);
          } else if (e instanceof DeveloperError) {
            throw e;
          } else {
            this._retryRelay(relay, e);
          }
          return;
        }
        if (!current()) {
          await this._stopRelay(relay, Date.now() + ws.drainTimeoutMs);
          return;
        }
        if (this._relayFailures > 0) {
          log.info('the websocket relay started');
        }
        this._relay = relay;
        this._relayFailures = 0;
      })
      .finally(() => {
        this._relayStarting = undefined;
      });
    this._relayStarting = { epoch, done, controller };
    await done;
  }

  assertReady(server: string): void {
    const ws = this._provider;
    if (ws === undefined || this._isClosing) {
      throw new WsServerUnavailableError({ server });
    }
    if (ws.relay !== undefined && this._relay !== ws.relay) {
      throw new WsRelayUnavailableError({ server });
    }
  }

  send(connectionId: string, type: string, data: unknown): boolean {
    const connection = this._connections.get(connectionId);
    if (connection === undefined || !this._canReceive(connection)) {
      return false;
    }
    connection.send(type, data);
    return true;
  }

  async disconnectUser(userId: string): Promise<number> {
    // This pod first and always: it never waits for the relay.
    const closed = this._disconnect(userId);
    const relay = this._relay;
    if (relay !== undefined) {
      await relay.publish({ type: DISCONNECT_USER, data: userId });
    } else if (this._provider?.relay !== undefined) {
      throw new WsRelayUnavailableError({ server: this._provider.name });
    }
    return closed;
  }

  async broadcast(type: string, data: unknown): Promise<void> {
    if (this._isBroadcastOpen) {
      this._isBroadcastOpen = false;
      developerWarnings.warn(
        'leyyo.websocket.broadcast.unauthenticated',
        `The broadcast ${type} reaches connections that never authenticated`,
        {
          type,
          hint: 'The handlers of this server are secured one by one (or an auth message is verified), but nothing requires a connection to authenticate: every open connection gets every broadcast. This is said once, at the first broadcast.',
          fix: 'Require it: .ws({ isAuthRequired: true }) or WS_IS_AUTH_REQUIRED=true, or a security decorator on an @OnConnect handler; send private data to a room the handlers join. When every broadcast is public, suppress the key in WarningSettings.',
        },
      );
    }
    await this._send({ type, data });
  }

  async toRoom(room: string, type: string, data: unknown): Promise<void> {
    await this._send({ room, type, data });
  }

  async close(timeoutMs?: number): Promise<void> {
    this._relayEpoch++;
    this._relayStarting?.controller.abort();
    this._isClosing = true;
    this._detachUpgrades();
    try {
      const ws = this._provider;
      const deadline = Date.now() + Math.min(ws?.drainTimeoutMs ?? 10_000, timeoutMs ?? Infinity);
      const relay = this._relay;
      this._relay = undefined;
      this._relayRetry?.();
      this._relayRetry = undefined;
      this._relayFailures = 0;
      if (relay !== undefined) {
        await this._stopRelay(relay, deadline);
      }
      await this._closePlugs(deadline);
      await this._drain(deadline);
      for (const connection of [...this._connections.values()]) {
        try {
          connection.close(1001, 'going away');
        } catch (e) {
          log.error('websocket connection failed to close', e);
        }
      }
      // The disconnect handlers of the connections closed above.
      await this._drain(deadline);
      if (ws !== undefined) {
        await this._closeWithin('provider', (signal) => ws.close(signal), deadline, {
          provider: ws.name,
        });
      }
      // The disconnect handlers of the connections the provider cut.
      await this._drain(deadline);
    } finally {
      this._provider = undefined;
      this._isClosing = false;
    }
  }

  private _detachUpgrades(): void {
    this._removeUpgrades?.();
    this._removeUpgrades = undefined;
  }

  private _stopRelay(relay: WsRelay, deadline: number): Promise<void> {
    return this._closeWithin('relay', () => relay.stop(), deadline);
  }

  /** Starts cleanup even when earlier phases used the whole budget. */
  private async _closeWithin(
    part: 'relay' | 'provider' | 'plug',
    work: (signal: AbortSignal) => Promise<void>,
    deadline: number,
    fields: Record<string, unknown> = {},
  ): Promise<void> {
    const controller = new AbortController();
    const stopping = Promise.resolve()
      .then(() => work(controller.signal))
      .then(
        () => true,
        (error: unknown) => {
          log.error(`websocket ${part} failed to close`, error, fields);
          return true;
        },
      );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<false>((resolve) => {
      timer = setTimeout(
        () => {
          controller.abort();
          resolve(false);
        },
        Math.max(deadline - Date.now(), 0),
      );
      timer.unref();
    });
    try {
      if (!(await Promise.race([stopping, expired]))) {
        log.warn(`websocket ${part} did not close in time`, fields);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  $testReset(): void {
    this._detachUpgrades();
    this._relayEpoch++;
    this._relayStarting?.controller.abort();
    this._provider = undefined;
    this._path = '';
    this._messages = new Map();
    this._observePath = noop;
    this._connects = [];
    this._authenticates = [];
    this._disconnects = [];
    this._isAuthRequired = false;
    this._authTimeoutMs = 0;
    this._maxAuthWaitMessages = 16;
    this._maxAuthWaitBytes = 1_048_576;
    this._isBroadcastOpen = false;
    this._connections = new Map();
    this._peers = new Map();
    this._rooms = new Rooms();
    this._relay = undefined;
    this._relayRetry?.();
    this._relayRetry = undefined;
    this._relayFailures = 0;
    this._localWarnedAt = 0;
    this._pipeline = pipeline;
    this._running = new Set();
    this._owners = new WeakMap();
    this._isClosing = false;
    this._plugTypes = new Map();
    this._plugs = [];
    this._plugObservers = new Map();
    this._expiryGraceMs = 0;
    this._authCloseCode = 1008;
    this._lazy = new Map();
    this._isMounted = false;
  }

  /**
   * Mounts the plugs of the provider (`plugs`): their types must be free (not reserved, not a
   * handler's, not another plug's), then each checks the server and starts.
   * @throws {DeveloperError} `leyyo.websocket.plug-type-taken`, `leyyo.websocket.invalid-type`, and
   * the errors of a plug's `mount`.
   */
  private _mountPlugs(ws: WsProvider): void {
    for (const plug of ws.plugs) {
      for (const type of plug.types) {
        if (!MESSAGE_TYPE.test(type) || RESERVED_TYPES.includes(type)) {
          throw setupError(
            'leyyo.websocket.invalid-type',
            `The plug ${plug.name} takes the message type '${type}', which is not dotted kebab-case or is one the server keeps`,
            {
              plug: plug.name,
              type,
              reserved: RESERVED_TYPES,
              hint: 'A plug takes messages of its own types beside the handlers; a type is dotted kebab-case, and the server keeps error, ping, pong and auth for itself.',
              fix: `Give the plug ${plug.name} dotted kebab-case types other than ${RESERVED_TYPES.join(', ')}.`,
            },
          );
        }
        const other = this._messages.has(type)
          ? 'a handler'
          : this._plugTypes.has(type)
            ? `the plug ${this._plugTypes.get(type)?.name ?? ''}`
            : undefined;
        if (other !== undefined) {
          throw setupError(
            'leyyo.websocket.plug-type-taken',
            `The message type '${type}' of the plug ${plug.name} is taken by ${other}`,
            {
              plug: plug.name,
              type,
              hint: 'A message type is routed to one taker; a plug and a handler (or two plugs) of the same type would leave it unclear which one answers.',
              fix: `Give the handler another type than '${type}', or leave the plug ${plug.name} out of .ws({ plugs }).`,
            },
          );
        }
        this._plugTypes.set(type, plug);
      }
    }
    const host: WsPlugHost = {
      label: ws.label,
      hasAuthenticate: this._authenticates.length > 0,
      authCloseCode: this._authCloseCode,
      deliver: (room, type, data, fields) => {
        this._plugObservers.get(type)?.();
        for (const connection of this._rooms.of(room)) {
          if (this._canReceive(connection)) {
            connection.send(type, data, fields);
          }
        }
      },
    };
    for (const plug of ws.plugs) {
      plug.mount(host);
      this._plugs.push(plug);
      this._expiryGraceMs = Math.max(this._expiryGraceMs, plug.expiryGraceMs);
    }
  }

  /** Closes the plugs; one that fails is logged, the rest still close. */
  private async _closePlugs(deadline: number): Promise<void> {
    const plugs = this._plugs;
    this._plugs = [];
    for (const plug of plugs) {
      await this._closeWithin('plug', () => plug.close(), deadline, { plug: plug.name });
    }
  }

  /**
   * Runs `work` with a `Within` that marks the code it runs as this task's own (`_own`), and keeps
   * the task among the running handlers until it settles.
   */
  private _trackOwn<T>(within: Within, work: (own: Within) => Promise<T>): Promise<T> {
    const marker = {};
    const task = work((fn) => within(() => this._own.run(marker, fn)));
    this._owners.set(marker, task);
    return this._track(task);
  }

  /** Keeps `task` among the running handlers until it settles. */
  private _track<T>(task: Promise<T>): Promise<T> {
    this._running.add(task);
    const forget = (): void => {
      this._running.delete(task);
    };
    task.then(forget, forget);
    return task;
  }

  /**
   * Waits for the running handlers, also the ones they start, until `deadline`; the ones still
   * running then are logged and left behind.
   */
  private async _drain(deadline: number): Promise<void> {
    // A close called from a handler never waits for that handler: it waits for the close.
    const marker = this._own.getStore();
    const own = marker === undefined ? undefined : this._owners.get(marker);
    for (;;) {
      const others = [...this._running].filter((t) => t !== own);
      if (others.length === 0) {
        return;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        log.warn('websocket handlers still running at close', {
          running: others.length,
        });
        return;
      }
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left);
        timer.unref();
      });
      try {
        await Promise.race([Promise.allSettled(others), timeout]);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  /**
   * Reports the path and the message types on the hub (`callEndpointTool` of `@leyyo/core`): the
   * path stands for the connection, each type is an endpoint of the path with the type in
   * `method`. Declared now; observed with the first connection, and the first message of the type.
   * The types of the plugs are reported the same way, observed with the first message that reaches
   * the plug, and so are their topics (`isTopic` of their catalog), observed with the first event
   * delivered: a client subscribes to them, so the server serves them. The other types the server
   * sends out (`send`, `broadcast`, `toRoom`, a plug's notices) are not reported: role `server` is
   * what it serves.
   */
  private _report(tech: string): void {
    this._plugObservers = new Map();
    for (const endpoint of this._endpointsOf(tech)) {
      callEndpointTool.declare(endpoint);
      const observe = callEndpointTool.observer(endpoint);
      const type = endpoint.method;
      const mounted = type === undefined ? undefined : this._messages.get(type);
      if (type === undefined) {
        this._observePath = observe;
      } else if (mounted === undefined) {
        this._plugObservers.set(type, observe);
      } else {
        this._messages.set(type, { ...mounted, observe });
      }
    }
  }

  /**
   * The path, the message types and the plugs' types and topics as call endpoints, in this order:
   * what `_report` declares at the mount, and what `callEndpointTool` reads again when the hub
   * gets its transport after it (leyyo/common-mono `docs/hooks.md`, section 9). Built from what
   * the server keeps to route its messages, never a list of its own.
   */
  private _endpointsOf(tech: string): CallEndpointInput[] {
    const path: CallEndpointInput = { area: 'websocket', tech, role: 'server', target: this._path };
    const topics = this._plugs.flatMap((plug) => [
      ...plug.types,
      ...(plug.catalog?.sends ?? []).filter((m) => m.isTopic === true).map((m) => m.type),
    ]);
    return [
      path,
      ...[...this._messages.keys(), ...topics].map((type) => ({ ...path, method: type })),
    ];
  }

  /** Starts a relay; what arrives on its channel goes to this pod's connections. */
  private async _startRelay(
    relay: WsRelay,
    current: () => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    await relay.start((message: unknown) => {
      if (!current() || this._relay !== relay) {
        return;
      }
      // What arrives on the channel goes to browsers: only a message of the server's own shape.
      const checked = this._checkRelayed(message);
      if (checked !== undefined) {
        this._deliver(checked);
      }
    }, signal);
  }

  /**
   * Tries to start the relay again after a growing wait (1 s doubled up to 30 s, spread by ±20 %),
   * until it starts,
   * the server closes or another provider is mounted. A `DeveloperError` ends the tries.
   */
  private _retryRelay(relay: WsRelay, e: unknown): void {
    this._relayFailures += 1;
    const waitMs = retryTool.delayOf(RELAY_RETRY, this._relayFailures);
    log.warn(
      'the websocket relay could not start; broadcasts and room messages reach only this pod until it does',
      e,
      { failures: this._relayFailures, retryInMs: waitMs },
    );
    // On `backgroundWork` of `@leyyo/core`: a wait for the relay never keeps the process alive. It
    // is not deferred work: the stop need not wait for a relay that would only be stopped again.
    this._relayRetry = backgroundWork.retryLater('leyyo.websocket.WsServer.relay', waitMs, () => {
      this._relayRetry = undefined;
      if (this._isClosing || this._relay !== undefined || this._provider?.relay !== relay) {
        return;
      }
      void this.connectRelay().catch((error: unknown) => {
        log.error('the websocket relay cannot start; it is not tried again', error);
      });
    });
  }

  /** Warns, at most once a minute, that a message reached only this pod: the relay has not started. */
  private _warnLocal(type: string): void {
    const now = Date.now();
    if (now - this._localWarnedAt < LOCAL_WARN_MS) {
      return;
    }
    this._localWarnedAt = now;
    log.warn('a websocket message reached only this pod: the relay has not started', { type });
  }

  /**
   * Through the relay when it runs, straight to this process's connections otherwise.
   * @throws {DeveloperError} `leyyo.websocket.invalid-type` for a type the pods would refuse from
   * the relay.
   */
  private async _send(message: WsRelayMessage): Promise<void> {
    if (this._relay === undefined) {
      if (this._provider?.relay !== undefined) {
        // A relay is set up but has not started (it is tried again): the other pods miss it.
        this._warnLocal(message.type);
      }
      this._deliver(message);
      return;
    }
    if (!this._isRelayType(message.type)) {
      throw setupError(
        'leyyo.websocket.invalid-type',
        `A message sent through the relay has a dotted kebab-case type such as 'orders.changed', and never ${RESERVED_TYPES.join(', ')}: '${message.type}'`,
        {
          type: message.type,
          reserved: RESERVED_TYPES,
          hint: "The pods take from the relay only messages of the server's own shape, so a type they would refuse is refused here, before it is lost.",
          fix: "Name the message in dotted kebab-case: wsServer.broadcast('orders.changed', data).",
        },
      );
    }
    await this._relay.publish(message);
  }

  /** Whether a type may travel through the relay: a message type, not one of the server's own. */
  private _isRelayType(type: unknown): boolean {
    return typeof type === 'string' && MESSAGE_TYPE.test(type) && !RESERVED_TYPES.includes(type);
  }

  /**
   * A message of the relay when it has the server's shape: only `type` (dotted kebab-case, not
   * reserved), `data` (plain JSON) and `room` (text), at most `maxPayloadBytes` as JSON. Anything
   * else (another publisher on the channel, a broken message) is dropped and logged, never sent
   * to the browsers. The relay's messages are not signed: whoever may publish on the channel
   * reaches the browsers within this shape.
   */
  private _checkRelayed(message: unknown): WsRelayMessage | undefined {
    const reason = this._relayProblem(message);
    if (reason === undefined) {
      return message as WsRelayMessage;
    }
    const type =
      typeof message === 'object' && message !== null && 'type' in message
        ? message.type
        : undefined;
    log.warn('relay message dropped', {
      reason,
      ...(typeof type === 'string' ? { type: type.slice(0, 64) } : {}),
    });
    return undefined;
  }

  /** Why a message of the relay is refused; `undefined` when it is not. */
  private _relayProblem(message: unknown): string | undefined {
    if (typeof message !== 'object' || message === null || Array.isArray(message)) {
      return 'not-an-object';
    }
    if (Object.keys(message).some((key) => !RELAY_FIELDS.includes(key))) {
      return 'unknown-field';
    }
    const { room, type, data } = message as Record<string, unknown>;
    if (type === DISCONNECT_USER) {
      return typeof data === 'string' && data !== '' && data.length <= MAX_USER_LENGTH
        ? undefined
        : 'invalid-user';
    }
    if (!this._isRelayType(type)) {
      return 'invalid-type';
    }
    if (
      room !== undefined &&
      (typeof room !== 'string' || room === '' || room.length > MAX_ROOM_LENGTH)
    ) {
      return 'invalid-room';
    }
    if (data !== undefined && !isJson(data)) {
      return 'invalid-data';
    }
    const maxBytes = this._provider?.maxPayloadBytes ?? 1_048_576;
    if (Buffer.byteLength(JSON.stringify({ room, type, data }), 'utf8') > maxBytes) {
      return 'too-large';
    }
    return undefined;
  }

  /**
   * Sends a message to the connections of this process: all of them, or a room's; only those
   * that may receive it (`_canReceive`).
   */
  private _deliver(message: WsRelayMessage): void {
    if (message.type === DISCONNECT_USER) {
      this._disconnect(message.data as string);
      return;
    }
    const targets =
      message.room === undefined ? this._connections.values() : this._rooms.of(message.room);
    for (const connection of targets) {
      if (this._canReceive(connection)) {
        connection.send(message.type, message.data);
      }
    }
  }

  /** Closes the connections of a user on this pod; how many. */
  private _disconnect(userId: string): number {
    return this._endThose('user', userId, 'signed out');
  }

  /**
   * Closes the connections of this pod whose session or token was revoked. The pods hear it each
   * from who revoked it, so it does not go through the relay.
   */
  endRevoked({ kind, id }: RevokedCredential): void {
    const closed = this._endThose(kind, id, 'credentials revoked');
    if (closed > 0) {
      log.info('connections of a revoked credential are closed', { kind, closed });
    }
  }

  /** Closes the connections that belong to `id`; one whose handlers run is asked again after them. */
  private _endThose(kind: EndKind, id: string, reason: string): number {
    let closed = 0;
    for (const connection of [...this._connections.values()]) {
      if (connection.isClosing) {
        continue;
      }
      if (idOf(connection, kind) === id) {
        connection.close(this._authCloseCode, reason);
        closed++;
      } else if (!connection.isReady || connection.inFlight > 0) {
        (connection.ended ??= new Set()).add(endKey(kind, id));
      }
    }
    return closed;
  }

  /**
   * Takes the user, the session and the token a handler of the connection knows; read in the
   * context the handler ran in, with the claims it verified. One signed out or revoked while the
   * handler ran closes the connection.
   */
  private _identify(
    connection: Connection,
    claims: Readonly<Record<string, unknown>> | undefined,
  ): void {
    connection.userId = caller.userId ?? connection.userId;
    if (claims === undefined) {
      connection.sessionId = caller.sessionId ?? connection.sessionId;
    } else {
      // New credentials replace the old ones, also when they name no session or token.
      const { jti } = claims;
      connection.sessionId = caller.sessionId;
      connection.tokenId = typeof jti === 'string' ? jti : undefined;
    }
    const { ended } = connection;
    if (ended === undefined || connection.isClosing) {
      return;
    }
    const has = (kind: EndKind): boolean => {
      const id = idOf(connection, kind);
      return id !== undefined && ended.has(endKey(kind, id));
    };
    if (has('user')) {
      connection.close(this._authCloseCode, 'signed out');
    } else if (has('session') || has('token')) {
      connection.close(this._authCloseCode, 'credentials revoked');
    }
  }

  /** Counts a connection of an address in (`1`) or out (`-1`). */
  private _countPeer(peer: string | undefined, change: 1 | -1): void {
    if (peer === undefined) {
      return;
    }
    const count = (this._peers.get(peer) ?? 0) + change;
    if (count > 0) {
      this._peers.set(peer, count);
    } else {
      this._peers.delete(peer);
    }
  }

  /** The error of the limit that `more` connections of `peer` would pass; `undefined` for none. */
  private _fullFor(peer: string | undefined, more: 0 | 1): BaseError | undefined {
    const { maxConnections, maxConnectionsPerPeer } = this._provider ?? {};
    if (maxConnections !== undefined && this._connections.size + more > maxConnections) {
      return new WsServerFullError();
    }
    if (
      maxConnectionsPerPeer !== undefined &&
      peer !== undefined &&
      (this._peers.get(peer) ?? 0) + more > maxConnectionsPerPeer
    ) {
      return new PeerConnectionsFullError();
    }
    return undefined;
  }

  /**
   * Whether sends, broadcasts and room messages reach a connection: its connect handlers passed,
   * this side is not closing it and, while the server requires it (`isAuthRequired`), it authenticated. Answers to its own
   * messages reach it either way.
   */
  private _canReceive(connection: Connection): boolean {
    return (
      connection.isReady &&
      !connection.isClosing &&
      (!this._isAuthRequired || connection.isAuthenticated)
    );
  }

  /** Runs the connect handlers; the first error closes the connection (1008). */
  private async _connect(connection: Connection, within: Within): Promise<boolean> {
    let isOpen = true;
    // The claims a security middleware of an `@OnConnect` handler verified (`@Authenticate` writes
    // them): the connection is closed when they expire, as after an `auth` message (finding
    // 12b-37 of the review of 2026-11-30). Read inside `within`, where the handlers wrote them.
    let claims: Readonly<Record<string, unknown>> | undefined;
    await within(async () => {
      for (const plan of this._connects) {
        let context: HandlerContext | undefined;
        const local = localOf(connection);
        const result = await this._invoke(connection, plan, undefined, (ctx) => {
          local(ctx);
          context = ctx;
        });
        if (!result.ok) {
          this._logFailure(result);
          connection.close(1008, result.body.name);
          isOpen = false;
          return;
        }
        claims = context?.find(AUTH_CLAIMS) ?? claims;
      }
      this._identify(connection, claims);
    });
    connection.isReady = !connection.isClosed && !connection.isClosing && isOpen;
    if (connection.isReady && claims !== undefined) {
      this._expireAt(connection, expiryOf(claims));
    }
    return isOpen;
  }

  /**
   * Runs a handler for the client of a connection: its `ctx.signal`, which its outgoing calls take,
   * aborts with `ClientGoneError` when the client goes away before it ended.
   */
  private async _invoke(
    connection: Connection,
    plan: HandlerPlan,
    data: unknown,
    prepare: (ctx: HandlerContext) => void,
  ): ReturnType<HandlerPlan['invoke']> {
    let call: RunningCall | undefined;
    try {
      return await plan.invoke(data, (ctx) => {
        call = ctx.$leyyo;
        connection.follow(call);
        prepare(ctx);
      });
    } finally {
      if (call !== undefined) {
        connection.release(call);
      }
    }
  }

  /** Runs the handler of a message in a context of its own, below the connection's. */
  private async _receive(connection: Connection, message: WsInbound): Promise<void> {
    if (message.type === 'ping') {
      // The client's own liveness check: answered here, without a handler or a metric.
      if (message.answer !== undefined) {
        message.answer({ data: message.data ?? null });
      } else {
        connection.send('pong', message.data ?? null);
      }
      return;
    }
    if (message.type === 'auth' && this._authenticates.length > 0) {
      await this._receiveAuth(connection, message);
      return;
    }
    if (
      connection.authWait !== undefined &&
      !(await this._awaitAuth(connection, connection.authWait, message))
    ) {
      // Refused (the auth was rejected or timed out, or too much waits) or the connection closed.
      return;
    }
    const plug = this._plugTypes.get(message.type);
    if (plug !== undefined) {
      // A plug's own type: the plug decides, also for a connection that has not authenticated.
      this._plugObservers.get(message.type)?.();
      const call = new AbortController();
      connection.follow(call);
      try {
        await plug.receive({
          type: message.type,
          data: message.data,
          connection,
          isAsking: message.answer !== undefined,
          signal: call.signal,
          answer: (answer) => {
            this._answer(connection, message, answer);
          },
        });
      } finally {
        connection.release(call);
      }
      return;
    }
    const mounted = this._messages.get(message.type);
    let answer: WsAnswer;
    // The language of the answer, read where its texts were written.
    let read = readLanguage;
    if (this._isAuthRequired && !connection.isAuthenticated) {
      // Before the connection authenticated: no handler, and no word of which types have one.
      this._refuse(connection, message, new UnauthenticatedConnectionError());
      return;
    } else if (mounted === undefined) {
      const [result, language] = await this._notFound(connection, message.type);
      answer = answerOf(result, language, message.type);
      // A type no handler takes comes from the client; it never becomes a label of its own.
      wsMetrics.handled('unknown', 'error');
    } else {
      mounted.observe();
      const handled = await this._handledOf(mounted, message.type);
      if ('failed' in handled) {
        // The class of a lazy controller did not load: answered like a failing handler (a hidden
        // 500); the connection stays, and the next message of the type loads again.
        log.error('a lazy websocket controller could not be loaded', handled.failed, {
          type: message.type,
        });
        const result = toErrorResult(handled.failed, asl.correlationId);
        wsMetrics.handled(message.type, 'error');
        answer = answerOf(result, read(), message.type);
      } else if (handled.closed !== undefined) {
        // The client sees a hidden 500; the log names the problem, as the warning at start did.
        log.error('a closed websocket handler was called', handled.closed, { type: message.type });
        const result = toErrorResult(handled.closed, asl.correlationId);
        wsMetrics.handled(message.type, 'error');
        answer = answerOf(result, read(), message.type, handled.plan);
      } else {
        // A message runs in a fork of the connection's context: its path and connection id, and
        // the type of a handled message as its own `event`.
        const result = await asl.fork('ws', async () => {
          wsCall.set('event', message.type);
          callHandler.set('source', message.type);
          const local = localOf(connection);
          const { request } = connection;
          let context: HandlerContext | undefined;
          const done = await this._invoke(connection, handled.plan, message.data, (ctx) => {
            local(ctx);
            context = ctx;
            read = asl.bind(readLanguage);
          });
          if (done.ok && connection.request === request) {
            // A handler with a security check of its own knows a user the connection does not. One
            // that ran past a new `auth` knows the old credentials: the connection left them.
            this._identify(connection, context?.find(AUTH_CLAIMS));
          }
          return done;
        });
        this._logFailure(result);
        wsMetrics.handled(message.type, result.ok ? 'ok' : 'error');
        answer = answerOf(result, read(), message.type, handled.plan);
      }
    }
    this._answer(connection, message, answer);
  }

  /** Answers a message with an error of the server itself, in the context of the message. */
  private _refuse(connection: Connection, message: WsInbound, error: BaseError): void {
    const result = toErrorResult(error, asl.correlationId);
    this._answer(connection, message, answerOf(result, readLanguage(), message.type));
  }

  /**
   * Runs an `auth` message and answers it. While it runs on a connection that has not
   * authenticated, the messages that come behind it wait (`_awaitAuth`); they are settled after
   * its answer was sent, in arrival order: they go on when the connection authenticated (or, the
   * credentials message being of a wrong shape, as they would have without the wait), and are
   * refused before the close when a handler rejected the credentials. With several `auth`
   * messages running at once, each runs as it always did; the waiting ends with the first that
   * authenticates the connection or is rejected, else with the last one.
   */
  private async _receiveAuth(connection: Connection, message: WsInbound): Promise<void> {
    let wait: AuthWait | undefined;
    if (!connection.isAuthenticated && !connection.isClosed) {
      wait = connection.authWait ??= { pending: 0, bytes: 0, waiters: [] };
      wait.pending += 1;
    }
    let isRejected = false;
    try {
      const auth = await this._auth(connection, message.data);
      isRejected = auth.isRejected;
      this._answer(connection, message, auth.answer);
    } finally {
      if (wait !== undefined) {
        wait.pending -= 1;
        // Not its own any more when a close, the deadline or another auth settled it meanwhile.
        if (connection.authWait === wait) {
          if (isRejected) {
            this._releaseAuthWait(connection, 'refuse');
          } else if (connection.isAuthenticated || wait.pending === 0) {
            this._releaseAuthWait(connection, 'go');
          }
        }
      }
    }
    if (isRejected && !connection.isClosed) {
      // A refused handler may have written a part of the new identity into the connection's
      // context; the connection never goes on with it (finding 12b-38 of the review of 2026-11-30).
      connection.close(this._authCloseCode, 'authentication rejected');
    }
  }

  /**
   * Keeps a message that came while an `auth` of its connection runs, until that settles: `true`
   * when the message goes on, `false` when it was answered here or its connection closed. A
   * message beyond `maxAuthWaitMessages` or `maxAuthWaitBytes` is refused at once
   * (`AuthWaitFullError`) and not kept.
   */
  private _awaitAuth(connection: Connection, wait: AuthWait, message: WsInbound): Promise<boolean> {
    const bytes = this._bytesOf(message.data);
    const bound =
      wait.waiters.length >= this._maxAuthWaitMessages
        ? 'messages'
        : wait.bytes + bytes > this._maxAuthWaitBytes
          ? 'bytes'
          : undefined;
    if (bound !== undefined) {
      this._refuse(connection, message, new AuthWaitFullError({ bound }));
      return Promise.resolve(false);
    }
    wait.bytes += bytes;
    return new Promise<boolean>((resolve) => {
      // Bound to the message's own context: a refusal is written there (its correlation id).
      wait.waiters.push(
        asl.bind((outcome: AuthWaitOutcome) => {
          if (outcome === 'refuse') {
            this._refuse(connection, message, new UnauthenticatedConnectionError());
          }
          resolve(outcome === 'go');
        }),
      );
    });
  }

  /** Settles the messages that wait for the connection's `auth`, in arrival order; keeps none. */
  private _releaseAuthWait(connection: Connection, outcome: AuthWaitOutcome): void {
    const wait = connection.authWait;
    if (wait === undefined) {
      return;
    }
    connection.authWait = undefined;
    for (const settle of wait.waiters) {
      settle(outcome);
    }
  }

  /** The bytes a waiting message's data holds: its length as text or binary, else as JSON. */
  private _bytesOf(data: unknown): number {
    if (data === undefined || data === null) {
      return 0;
    }
    if (typeof data === 'string') {
      return Buffer.byteLength(data);
    }
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      return data.byteLength;
    }
    try {
      // `undefined` for a value JSON leaves out (a function, a symbol).
      const text = JSON.stringify(data) as string | undefined;
      return text === undefined ? 0 : Buffer.byteLength(text);
    } catch {
      // Data no JSON can carry (a cycle): never from the wire; it takes the whole room.
      return Number.MAX_SAFE_INTEGER;
    }
  }

  /**
   * The compiled handler of a mounted type: its plan, or for a lazy controller the plan its class
   * gives once loaded (one load shared by the messages that come meanwhile); `failed` when the class
   * did not load or is no controller of the declared types.
   */
  private async _handledOf(
    mounted: Mounted,
    type: string,
  ): Promise<Handled | { readonly failed: unknown }> {
    if (mounted.plan !== undefined) {
      return mounted.closed === undefined
        ? { plan: mounted.plan }
        : { plan: mounted.plan, closed: mounted.closed };
    }
    const lazy = mounted.lazy;
    if (lazy === undefined) {
      return { failed: new MessageNotFoundError({ type }) };
    }
    try {
      const container = lazy.compile.container;
      const loaded = await lazy.host.load(container === undefined ? {} : { container });
      // The types were checked against the class at its load: every declared one is there.
      return loaded.get(type) ?? { failed: new MessageNotFoundError({ type }) };
    } catch (e) {
      return { failed: e };
    }
  }

  /**
   * The records of the `@Lazy()` controllers (`lazyRecords.of('ws-controller')`), by FQN.
   * @throws {DeveloperError} `leyyo.websocket.duplicate-controller` for a class with a record that
   * `wsServer.lazy` declares too.
   */
  private _records(): Map<string, LazyRecord> {
    const records = new Map<string, LazyRecord>();
    for (const record of lazyRecords.of(LAZY_KIND)) {
      if (this._lazy.get(record.fqn)?.isRecorded === false) {
        throw setupError(
          'leyyo.websocket.duplicate-controller',
          `The WebSocket controller ${record.fqn} is marked @Lazy() and declared with wsServer.lazy as well`,
          {
            controller: record.fqn,
            file: record.file,
            hint: 'A lazy controller is known by its FQN and routed its types once, so it has one declaration: the record leyyo extract wrote of its @Lazy() class, or wsServer.lazy.',
            fix: `Keep @Lazy() on the class and remove wsServer.lazy('${record.fqn}', { ... }), or the other way round.`,
          },
        );
      }
      records.set(record.fqn, record);
    }
    return records;
  }

  /**
   * A lazy controller from the record of its `@Lazy()` class: the types of its `@OnMessage`
   * methods, as `leyyo extract` read them.
   * @throws {DeveloperError} `leyyo.websocket.no-types` for a record without a type.
   */
  private _fromRecord(record: LazyRecord): LazyController {
    // The record holds what the decorators were given; the area knows its shape.
    const data = record.data as Partial<LazyHostData>;
    const types = (data.methods ?? []).flatMap((m) => m.args as readonly string[]);
    if (types.length === 0) {
      throw setupError(
        'leyyo.websocket.no-types',
        `The record of the lazy WebSocket controller ${record.fqn} has no message type`,
        {
          controller: record.fqn,
          file: record.file,
          hint: 'A lazy controller is routed at start the types of the @OnMessage methods its record lists, before its class is loaded; without one it would never run.',
          fix: 'Give the class an @OnMessage method and run leyyo extract; never edit src/leyyo/gen/lazy.ts by hand.',
        },
      );
    }
    return {
      options: { types },
      host: this._lazyHost(record.fqn),
      isRecorded: true,
      compile: {},
      isConnectionSecured: false,
    };
  }

  /**
   * The declaration of a controller class in the shape of its record, so `lazyRecords.verify`
   * compares the two: built by `lazyRecords.hostDataOf`, in the order of `leyyo extract`.
   */
  private _recordDataOf(cls: AnyClass): LazyHostData {
    return lazyRecords.hostDataOf(cls, { host: controllerDef, method: messageDef });
  }

  /**
   * The declaration of a lazy controller through `lazyHost` of `@leyyo/core`, with the server's
   * errors.
   * @throws {DeveloperError} `leyyo.websocket.invalid-controller` for a malformed FQN.
   */
  private _lazyHost(entry: LazyEntryLike): LazyHost<ReadonlyMap<string, Handled>> {
    return lazyHost<ReadonlyMap<string, Handled>>(entry, {
      errors: {
        invalid: (controller) =>
          new DeveloperError(
            'leyyo.websocket.invalid-controller',
            `Invalid FQN of a lazy WebSocket controller: ${controller}`,
            {
              controller,
              hint: 'A lazy controller is known by the FQN of its class, the entry of a unit that imports its file; the FQN is a dotted name.',
              fix: "wsServer.lazy('velo.reports.ReportSocket', { types: ['reports.build'] }), with @Fqn('velo.reports.ReportSocket') on the class.",
            },
          ),
        unlisted: (controller) =>
          setupError(
            'leyyo.websocket.lazy-without-unit',
            `The lazy WebSocket controller ${controller} is the entry of no unit`,
            {
              controller,
              hint: 'A lazy controller is imported through the catalog of @leyyo/core, which finds its file by the entry of a unit; no defined unit lists the FQN.',
              fix: `defineUnit('velo.reports.ReportsUnit', { entries: { '${controller}': () => import('./report.socket.ts') } });\nand check both FQNs for a typo.`,
            },
          ),
        loadFailed: (e, controller) =>
          DeveloperError.from(
            e,
            `The lazy WebSocket controller ${controller} could not be loaded`,
            {
              $code: 'leyyo.websocket.lazy-load-failed',
              controller,
              hint: 'A lazy controller is imported through the entry of its unit when the first message of its types comes; the import failed (a missing module, an error at its top level, a dependency of the unit). The message is answered with a hidden error and the next one loads again.',
              fix: `Check the entry of ${controller} in its unit: entries: { '${controller}': () => import('./report.socket.ts') }, and that the module loads on its own.`,
            },
          ),
      },
      prepare: (target, controller) => this._compileLazy(target, controller),
      onLoaded: (_loaded, loadMs) => {
        log.info('lazy websocket controller loaded', { controller: lazyFqnOf(entry), loadMs });
      },
    });
  }

  /**
   * Checks that the class the catalog gave for a lazy controller is a controller of its declared
   * types, and compiles its handlers.
   * @throws {DeveloperError} `leyyo.websocket.lazy-not-a-controller`,
   * `leyyo.websocket.lazy-lifecycle-handler`, `leyyo.websocket.lazy-types-mismatch`, the
   * `leyyo.websocket.contract-*` errors, and the checks of `compileHandler`.
   */
  private _compileLazy(target: object, fqn: string): ReadonlyMap<string, Handled> {
    const declared = this._lazy.get(fqn);
    const cls = target as AnyClass;
    if (
      typeof target !== 'function' ||
      !registry.has(cls, controllerDef) ||
      declared === undefined
    ) {
      throw new DeveloperError(
        'leyyo.websocket.lazy-not-a-controller',
        `The lazy WebSocket controller ${fqn} is not a class of @WsController`,
        {
          controller: fqn,
          hint: 'The FQN of a lazy controller names its controller class; the catalog gave a target with that FQN which is no controller.',
          fix: `@Fqn('${fqn}')\n@WsController()\nexport class ReportSocket { @OnMessage('reports.build') build(data: BuildDto) { ... } }`,
        },
      );
    }
    this._checkLazyClass(cls, fqn);
    if (declared.isRecorded) {
      // The class keeps the declaration: compared with its record, a stale one is a warning.
      lazyRecords.verify(fqn, this._recordDataOf(cls));
    }
    wsApiCheck.check(cls, messageDef);
    const handled = new Map<string, Handled>();
    for (const entry of registry.decoratorsOf(cls, { def: messageDef })) {
      const member = entry.member ?? '';
      const type = entry.options as string;
      const plan = compileHandler(cls, member, declared.compile);
      const closed = unsecuredHandlers.check({
        cls,
        member,
        type,
        plan,
        isConnectionSecured: declared.isConnectionSecured,
      });
      handled.set(type, closed === undefined ? { plan } : { plan, closed });
    }
    if (declared.isRecorded) {
      return handled;
    }
    const types = declared.options.types;
    const unhandled = types.filter((t) => !handled.has(t));
    const undeclared = [...handled.keys()].filter((t) => !types.includes(t));
    if (unhandled.length > 0 || undeclared.length > 0) {
      throw new DeveloperError(
        'leyyo.websocket.lazy-types-mismatch',
        `The types of the lazy WebSocket controller ${fqn} differ from the @OnMessage methods of its class`,
        {
          controller: fqn,
          unhandled,
          undeclared,
          hint: 'A lazy controller is routed the types of wsServer.lazy from the start, before its class is loaded; each of them needs an @OnMessage method, and a method of another type would never get a message.',
          fix: `Declare exactly the types of its @OnMessage methods: wsServer.lazy('${fqn}', { types: [...] }).`,
        },
      );
    }
    return handled;
  }

  /**
   * A lazy controller's class takes only messages: `@OnConnect`, `@OnAuthenticate` and
   * `@OnDisconnect` run for every connection and decide at start how connections are secured, so
   * they stay on eager controllers.
   * @throws {DeveloperError} `leyyo.websocket.lazy-lifecycle-handler`.
   */
  private _checkLazyClass(cls: AnyClass, fqn: string): void {
    const members = [connectDef, authenticateDef, disconnectDef].flatMap((def) =>
      registry.decoratorsOf(cls, { def }).map((entry) => entry.member ?? ''),
    );
    if (members.length === 0) {
      return;
    }
    throw new DeveloperError(
      'leyyo.websocket.lazy-lifecycle-handler',
      `The lazy WebSocket controller ${fqn} has connection handlers: ${members.join(', ')}`,
      {
        controller: fqn,
        members,
        hint: '@OnConnect, @OnAuthenticate and @OnDisconnect run for every connection and decide at start whether connections are secured; a lazy controller loads on the first message of its types, too late for them.',
        fix: `Move ${members.join(', ')} to an eager @WsController class and keep only @OnMessage methods in ${fqn}.`,
      },
    );
  }

  /**
   * Sends the answer of a message: to its sender when it asked for one, an error as an `error`
   * message otherwise. An answer the socket cannot send (its data cannot be written as JSON) is
   * logged and answered with its error instead, like a handler that failed, so the client is
   * never left without an answer.
   */
  private _answer(connection: Connection, message: WsInbound, answer: WsAnswer): void {
    try {
      this._deliverAnswer(connection, message, answer);
      return;
    } catch (e) {
      log.error('websocket answer cannot be sent', e);
      const result = toErrorResult(e, asl.correlationId);
      if ('error' in answer || result.ok) {
        return;
      }
      try {
        this._deliverAnswer(connection, message, { error: result.body });
      } catch (again) {
        log.error('websocket answer cannot be sent', again);
      }
    }
  }

  private _deliverAnswer(connection: Connection, message: WsInbound, answer: WsAnswer): void {
    if (message.answer !== undefined) {
      message.answer(answer);
    } else if ('error' in answer) {
      connection.send('error', answer.error);
    }
  }

  /**
   * Takes new credentials for the open connection (`{ authorization: 'Bearer ...' }`), only the
   * headers of `credentialHeaders`, as texts: the `@OnAuthenticate` handlers run with them as
   * `CALL_REQUEST`, in the connection's context. When all pass, they replace those headers of the
   * connection's request, so its next messages are verified with them, and the connection is
   * authenticated, and it is closed when they expire (`exp` of the verified claims). A message of
   * another shape is answered with its error and the connection keeps what it had; a handler that
   * refuses is answered with its error and the connection is closed after the answer
   * (`isRejected`, `WS_AUTH_CLOSE_CODE`): the refused handlers ran in the connection's context and
   * may have left a part of the identity there.
   */
  private async _auth(
    connection: Connection,
    data: unknown,
  ): Promise<{ readonly answer: WsAnswer; readonly isRejected: boolean }> {
    const allowed = this._provider?.credentialHeaders ?? ['authorization'];
    const entries =
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? Object.entries(data).map(([name, value]): [string, unknown] => [
            name.toLowerCase(),
            value,
          ])
        : [];
    const isValid =
      entries.length > 0 &&
      entries.every(([name, value]) => allowed.includes(name) && typeof value === 'string');
    if (!isValid) {
      const result = toErrorResult(
        new InvalidCredentialsMessageError({ allowed: allowed.join(',') }),
        asl.correlationId,
      );
      return {
        answer: answerOf(result, readLanguage(), 'auth'),
        isRejected: false,
      };
    }
    const request: CallRequest = {
      ...connection.request,
      headers: {
        ...connection.request.headers,
        ...(Object.fromEntries(entries) as Record<string, string>),
      },
    };
    const local = localOf(connection, request);
    let claims: Readonly<Record<string, unknown>> | undefined;
    for (const plan of this._authenticates) {
      let context: HandlerContext | undefined;
      let read = readLanguage;
      const result = await this._invoke(connection, plan, undefined, (ctx) => {
        local(ctx);
        context = ctx;
        read = asl.bind(readLanguage);
      });
      if (!result.ok) {
        this._logFailure(result);
        return { answer: answerOf(result, read(), 'auth'), isRejected: true };
      }
      // The claims its security middleware verified (`@Authenticate` writes them).
      claims = context?.find(AUTH_CLAIMS) ?? claims;
    }
    if (connection.isClosed) {
      return { answer: { data: false }, isRejected: false };
    }
    connection.request = request;
    connection.isAuthenticated = true;
    this._identify(connection, claims);
    clearTimeout(connection.authTimer);
    connection.authTimer = undefined;
    this._expireAt(connection, expiryOf(claims));
    return { answer: { data: true }, isRejected: false };
  }

  /**
   * Closes the connection (`WS_AUTH_CLOSE_CODE`, `credentials expired`) at `at` (epoch milliseconds), replacing
   * the time its earlier credentials set; `undefined` (credentials without an expiry) clears it.
   */
  private _expireAt(connection: Connection, at: number | undefined): void {
    clearTimeout(connection.expiryTimer);
    connection.expiryTimer = undefined;
    if (at === undefined) {
      return;
    }
    const left = at - Date.now();
    connection.expiryTimer = setTimeout(
      () => {
        if (left > MAX_TIMER_MS) {
          this._expireAt(connection, at);
        } else if (!connection.isClosed) {
          this._expire(connection);
        }
      },
      Math.min(Math.max(left, 0), MAX_TIMER_MS),
    );
    connection.expiryTimer.unref();
  }

  /**
   * Closes a connection whose credentials expired (`WS_AUTH_CLOSE_CODE`, `credentials expired`):
   * at once, or, when a plug keeps running messages (`expiryGraceMs`), once they ended or the grace
   * is over; it takes no new message meanwhile.
   */
  private _expire(connection: Connection): void {
    const close = (): void => {
      if (!connection.isClosed) {
        connection.close(this._authCloseCode, 'credentials expired');
      }
    };
    if (this._expiryGraceMs <= 0 || connection.inFlight === 0) {
      close();
      return;
    }
    connection.isExpiring = true;
    const grace = setTimeout(() => {
      connection.onIdle = undefined;
      close();
    }, this._expiryGraceMs);
    grace.unref();
    connection.onIdle = () => {
      connection.onIdle = undefined;
      clearTimeout(grace);
      close();
    };
  }

  /**
   * The answer to a type no handler takes, in a fork of the connection's context where the
   * application's enrichers of `ws` ran first (`@CallerLanguage` sets the language), so it comes
   * in the connection's language like the errors of a handler. An enricher that fails is skipped.
   */
  private _notFound(
    connection: Connection,
    type: string,
  ): Promise<readonly [HandlerResult, AnswerLanguage]> {
    return asl.fork('ws', async () => {
      const ctx = new HandlerContext({
        context: 'ws',
        host: WsServerImpl,
        member: 'message-not-found',
        raw: undefined,
      });
      localOf(connection)(ctx);
      const enrichers = this._pipeline.middleware.filter(
        (m) => m.def.middlewareKind === 'enricher' && (m.def.contexts ?? []).includes('ws'),
      );
      for (const m of enrichers) {
        await Promise.resolve(m.def.invoke(ctx, m.options)).catch(() => undefined);
      }
      const result = toErrorResult(new MessageNotFoundError({ type }), asl.correlationId);
      return [result, readLanguage()] as const;
    });
  }

  /** Logs the errors of the server's side (5xx); the client's own mistakes are only answered. */
  private _logFailure(result: InvokeResult): void {
    if (!result.ok && result.status >= 500) {
      log.error('websocket handler failed', result.error);
    }
  }
}

/** The language of a call as an answer needs it, read where its texts were written. */
interface AnswerLanguage {
  /** The language the call set (`callLanguage.given`); `undefined` when it set none. */
  readonly given: string | undefined;
  /** The locale its texts are written in (`callLanguage.locale`). */
  readonly locale: string;
}

/** The language of the running call. */
function readLanguage(): AnswerLanguage {
  return { given: callLanguage.given, locale: callLanguage.locale };
}

/**
 * The answer of a result: its data, or its error through the error filters (those of `plan`'s
 * handler and controller, then `wsErrorFilters`), with the locale of its texts (`withLanguage`).
 */
function answerOf(
  result: HandlerResult,
  call: AnswerLanguage,
  type: string,
  plan?: HandlerPlan,
): WsAnswer {
  if (result.ok) {
    return withLanguage({ data: result.body }, call);
  }
  const own = plan === undefined ? [] : wsErrorFilters.ofHandler(plan.host, plan.member);
  const body = wsErrorFilters.answer({ error: result.error, body: result.body, type }, own);
  return withLanguage({ error: body }, call);
}

/**
 * An answer with the locale of its texts (`language`), by the rule every Leyyo transport follows
 * for `Content-Language`: an error whose message the error texts wrote (the process has error
 * texts and the error is not the hidden `leyyo.core.InternalError`), or data of a call that set a language of
 * its own; none otherwise.
 */
function withLanguage(answer: WsAnswer, call: AnswerLanguage): WsAnswer {
  const isNamed =
    'error' in answer
      ? errorI18n.source !== undefined && answer.error.name !== HIDDEN_ERROR_NAME
      : call.given !== undefined;
  return isNamed ? { ...answer, language: call.locale } : answer;
}

/**
 * Gives the handler context of a call its connection and, as `CALL_REQUEST` of `@leyyo/core`, the
 * upgrade request it came in with, outside the async local storage: middleware that reads the
 * caller's credentials or headers (`@Authenticate`, the caller enrichers) reads it for every
 * message, so a token that expired or was revoked since the connection opened is refused.
 */
function localOf(
  connection: Connection,
  request: CallRequest = connection.request,
): (ctx: HandlerContext) => void {
  return (ctx) => {
    ctx.setLocal(WS_CONNECTION, connection);
    ctx.setLocal(CALL_REQUEST, request);
  };
}

/**
 * When credentials expire, in epoch milliseconds: the `exp` claim (seconds, as JWTs carry it);
 * `undefined` without one.
 * @see RFC 7519 4.1.4
 */
function expiryOf(claims: Readonly<Record<string, unknown>> | undefined): number | undefined {
  const exp = claims?.['exp'];
  return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : undefined;
}

/** The id of a connection a sign-out or a revocation asks for. */
function idOf(connection: Connection, kind: EndKind): string | undefined {
  switch (kind) {
    case 'user':
      return connection.userId;
    case 'session':
      return connection.sessionId;
    case 'token':
      return connection.tokenId;
  }
}

/** The key of one id in `Connection.ended`. */
const endKey = (kind: EndKind, id: string): string => `${kind}:${id}`;

const wsServerImpl = new WsServerImpl();

/** The WebSocket side of the process. */
export const wsServer: WsServer = wsServerImpl;

// `userSignOut.everywhere(userId)` cuts the connections last, once the sessions are gone. A process
// that serves no WebSocket has none to cut.
userSignOut.onSignOut('websocket-connections', (userId) => wsServer.disconnectUser(userId), {
  isLast: true,
});

// A session or a token the center revoked (`revocations` of `@leyyo/security`) ends its connections.
revocationSignal.listen({
  name: 'websocket-connections',
  revoked: (credential) => {
    wsServerImpl.endRevoked(credential);
  },
});

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.websocket.server', async () => {
  await wsServer.close();
  wsServer.$testReset();
});

/**
 * Puts the WebSocket server into the lifecycle: handlers are mounted when the application gets
 * ready; the connections are closed when the application drains. `wsMetrics` measures the
 * connections and the messages through `metricFactory` of `@leyyo/core`; they reach the metrics
 * endpoint once the application plugs a metrics package into the core. A server attached after
 * `start` ran (inside a ready hook that runs after it, or while the application runs) joins the
 * same way as it is attached (record-39).
 */
@Injectable()
export class WsServerHost {
  private _started = false;
  /** Whether the start still goes on (`serve` has not run): the relay of a late one starts there. */
  private _isStarting = true;

  /**
   * Mounts the handlers of the application this host runs in (the controllers of its container,
   * not every controller of the process), so the checks of the start see them, and registers a
   * non-critical health check, `websocket-<name>` (the provider's name), once per process. The
   * upgrades come once the HTTP server listens, in its `@OnServe`. From here to the close a server
   * joins as it is attached (record-39).
   */
  @OnReady()
  start(): void {
    this._started = true;
    this._isStarting = true;
    const ws = wsServer.mount({ container: containerOf(this) });
    // The area holds one server: the watch is told only when none was attached in time.
    wsAttachWatch.watch((w) => {
      this._startLate(w);
    });
    if (ws !== undefined) {
      this._registerCheck(ws.name);
    }
  }

  /**
   * Starts the relay, which takes the messages other processes send to connections, once the
   * checks of the start passed (common-1774): a start that fails them never takes one. The relay
   * of a server attached during the start (after `start`) starts here too, and fails the start as
   * one attached in time.
   */
  @OnServe()
  async serve(call?: HookCall): Promise<void> {
    await wsServer.connectRelay(call?.signal);
    this._isStarting = false;
  }

  /** Ends the watch, then closes the connections and the WebSocket server. */
  @OnDrain()
  async stop(call?: HookCall): Promise<void> {
    wsAttachWatch.unwatch();
    if (this._started) {
      this._started = false;
      await wsServer.close(call === undefined ? undefined : Math.max(0, call.timeoutMs - 1));
    }
  }

  /** Startup rollback skips drain and still needs to release mounted resources. */
  @OnShutdown()
  async rollback(call?: HookCall): Promise<void> {
    await this.stop(call);
  }

  /**
   * Brings a server attached after `start` into the lifecycle, in the attach itself: it is mounted
   * on the HTTP server with the plugs of its setup (the application has no controllers, or `start`
   * had refused them without a server) and its health check is registered; what the mount refuses
   * (no HTTP server, one that takes no upgrades, a taken path) reaches the caller of `attach()`.
   * During the start its relay starts in `serve`; after it, at once, a failure logged as an error.
   */
  private _startLate(ws: WsProvider): void {
    const mounted = wsServer.mount({ container: containerOf(this) });
    if (mounted === undefined) {
      return;
    }
    this._registerCheck(mounted.name);
    if (this._isStarting) {
      return;
    }
    wsServer.connectRelay().catch((e: unknown) => {
      log.error('A WebSocket server attached after the start failed to start its relay', e, {
        server: ws.name,
        provider: ws.tech,
      });
    });
  }

  /** The check of the server: up while it takes connections and its relay (if any) runs. */
  private _registerCheck(server: string): void {
    const name = `websocket-${server}`;
    if (!healthChecks.has(name)) {
      healthChecks.register({
        name,
        critical: false,
        check: () =>
          Promise.resolve().then(() => {
            wsServer.assertReady(server);
          }),
      });
    }
  }
}
