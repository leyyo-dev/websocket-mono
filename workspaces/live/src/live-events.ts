import {
  asl,
  backgroundWork,
  callHandler,
  config,
  developerWarnings,
  hub,
  logger,
  permissionCheck,
  type StopWork,
} from '@leyyo/core';
import {
  UnauthenticatedConnectionError,
  wsCall,
  wsMetrics,
  type WsPlugConnection,
  type WsPlugHost,
  type WsPlugMessage,
} from '@leyyo/websocket';
import type { LiveEventData, LiveResync, LiveTopics } from '@leyyo/websocket-types';
import { LiveConfig } from './config/live.config.ts';
import { InvalidLiveMessageError } from './errors/invalid-live-message.error.ts';
import { LiveSubscriptionForbiddenError } from './errors/live-subscription-forbidden.error.ts';
import { LiveTopicNotFoundError } from './errors/live-topic-not-found.error.ts';
import { liveAnswers } from './live-answers.ts';
import { LiveBuffer } from './live-buffer.ts';
import { LiveLifecycleNeeds } from './live-lifecycle-needs.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('LiveEvents'));

/** The hub area Live needs its topics for. */
const HUB_AREA = 'websocket';

/** The prefix of the rooms of Live, so they never meet the application's own rooms by chance. */
const ROOM_PREFIX = 'live:';

/** The longest `since` taken. */
const MAX_POSITION_LENGTH = 512;

/** The permission a caller needs to get the events of a topic, asked of `permissionCheck`. */
export interface WsLivePermission {
  /** The action, as the security package names it: `list`, `user.list`, ... */
  readonly action: string;
  /** The resource, an FQN (`app.User`); `undefined` for an action of the service. */
  readonly resource?: string;
}

/** A topic a client may subscribe to. */
export interface WsLiveTopic {
  /**
   * What the caller must be allowed to get the topic's events: the permission to list its entity.
   * `permissionCheck.has(action, resource)` of `@leyyo/core` answers, in the context of the
   * connection (the permissions its `@OnAuthenticate` handlers loaded); without a security hook
   * every caller may, as everywhere in Leyyo.
   */
  readonly permission: WsLivePermission;
  /**
   * The isolation names of the topic's records (`['tenant']`), as their events carry them
   * (`isolation` of the event's data); none for a global entity. A connection gets only the events
   * of its own values, read by `isolationOf`. Left out, an event that carries an isolation is
   * dropped with a developer warning, since every tenant would get it; `[]` says that every
   * subscriber may see the events of every tenant.
   */
  readonly isolation?: readonly string[];
}

/** The down direction of Live: what a client may subscribe to. */
export interface WsLiveEvents {
  /**
   * The topics a client may subscribe to, by name: the lifecycle topics of an entity
   * (`user.record-updated`, ...) or the service's own of the same form. Only these are taken from
   * the hub, and only these may be subscribed.
   */
  readonly topics: Readonly<Record<string, WsLiveTopic>>;
  /**
   * The isolation values of the connection's caller by name (`{ tenant: 't1' }`), read in its
   * context when it subscribes (after its `auth`); needed when a topic has `isolation`. A value
   * missing for a name of the topic refuses the subscription (403).
   */
  readonly isolationOf?: () => Readonly<Record<string, string | undefined>> | undefined;
}

/** A topic of a `subscribe` with its room and its `since`. */
interface Subscription {
  readonly topic: string;
  readonly room: string;
  readonly since: string | undefined;
}

/**
 * The down direction of Live: takes the declared topics from the hub on every pod (each pod has
 * its own connections), keeps their last events in a buffer per room and sends them, thin
 * (`{ id, revision }` and a `position`), to the connections of the room on this pod. A room is a
 * topic and an isolation, so a connection gets only its own tenant's events.
 */
export class LiveEvents {
  private _host: WsPlugHost | undefined;
  private _buffer = new LiveBuffer({ size: 1, maxAgeMs: 0 });
  /** What drops the needs of the hub. */
  private _needs: (() => void)[] = [];
  /** The reader Live declares for the lifecycle topics of the repositories of this process. */
  private readonly _lifecycle = new LiveLifecycleNeeds();
  /** The topics whose undeclared isolation was warned of. */
  private readonly _warned = new Set<string>();
  /** Stops the loop that prunes the buffer. */
  private _sweep: StopWork | undefined;

  /** Takes the declared topics. */
  constructor(private readonly _options: WsLiveEvents) {}

  /** The declared topics. */
  get topics(): readonly string[] {
    return Object.keys(this._options.topics);
  }

  /**
   * Needs the declared topics from the hub, declares itself the reader of those that are lifecycle
   * topics of a repository of this process (`LiveLifecycleNeeds`) and starts the buffer.
   */
  mount(host: WsPlugHost): void {
    this._host = host;
    const { bufferSize, bufferMs } = config.isLoaded ? config.get(LiveConfig) : new LiveConfig();
    this._buffer = new LiveBuffer({ size: bufferSize, maxAgeMs: bufferMs });
    for (const topic of this.topics) {
      this._needs.push(
        hub.need(HUB_AREA, topic, (data) => {
          this.hear(topic, data);
        }),
      );
    }
    void this._lifecycle.start(this.topics);
    if (bufferMs > 0) {
      // On `backgroundWork` of `@leyyo/core`: it never keeps the process alive.
      this._sweep = backgroundWork.every(
        'leyyo.websocket.live.sweep',
        Math.max(bufferMs, 1000),
        () => {
          this._buffer.prune();
        },
      );
    }
  }

  /** Drops the needs of the hub and the declared readers, and forgets the buffer. */
  close(): void {
    this._lifecycle.stop();
    for (const drop of this._needs) {
      drop();
    }
    this._needs = [];
    this._sweep?.();
    this._sweep = undefined;
    this._buffer.clear();
  }

  /**
   * Takes an event of a declared topic, as the hub hands it: its record's `id`, `revision` and
   * `isolation` (the data of an entity event). It is kept in its room's buffer and sent to the
   * room's connections of this pod, unless the room had it already (heard twice). An event of
   * another shape, or without a value of the topic's isolation, is dropped and logged.
   */
  hear(topic: string, data: unknown): void {
    const declared = this._options.topics[topic];
    const event = this._eventOf(data);
    if (declared === undefined || event === undefined) {
      log.debug('a live event of another shape is dropped', { topic });
      return;
    }
    const values: Record<string, string | undefined> = {};
    for (const name of declared.isolation ?? []) {
      const value = event.isolation?.[name];
      values[name] = typeof value === 'string' ? value : undefined;
    }
    if (this._isLeaking(topic, declared, event.isolation)) {
      return;
    }
    const room = this._roomOf(topic, declared, values);
    if (room === undefined) {
      log.debug('a live event without its isolation is dropped', { topic });
      return;
    }
    const position = `${String(event.data.revision)}@${event.data.id}`;
    if (this._buffer.add(room, position, event.data)) {
      this._host?.deliver(room, topic, event.data, { position });
    }
  }

  /**
   * Whether an event names an isolation its topic says nothing about: sent, it would reach every
   * tenant. One that names more than the topic declares is sent to the values declared. Both are
   * warned of, once per topic.
   */
  private _isLeaking(
    topic: string,
    declared: WsLiveTopic,
    isolation: Readonly<Record<string, unknown>> | undefined,
  ): boolean {
    if (isolation === undefined || declared.isolation?.length === 0) {
      return false;
    }
    const missing = Object.keys(isolation).filter(
      (name) =>
        isolation[name] !== undefined &&
        isolation[name] !== null &&
        declared.isolation?.includes(name) !== true,
    );
    if (missing.length === 0) {
      return false;
    }
    const isDropped = declared.isolation === undefined;
    if (!this._warned.has(topic)) {
      this._warned.add(topic);
      developerWarnings.warn(
        'leyyo.websocket.live.isolation.undeclared',
        `The events of the live topic ${topic} carry an isolation the topic does not declare: ${missing.join(', ')}`,
        {
          topic,
          missing,
          isDropped,
          hint: 'A subscriber gets the events of its own isolation values only for the names the topic declares. Without any, such an event would reach the subscribers of every tenant, so it is dropped; with some of them, it reaches every value of the names left out.',
          fix: `Declare them: '${topic}': { permission, isolation: ${JSON.stringify([...(declared.isolation ?? []), ...missing])} }, read by isolationOf. When every subscriber may see the events of every tenant, say isolation: [].`,
        },
      );
    }
    return isDropped;
  }

  /**
   * Subscribes the connection to topics: all of them or none. It answers `{ topics }`, then sends
   * the events of each room after `since` (or `resync` for a room that no longer reaches back so
   * far) and joins the rooms, with nothing in between, so no event is missed or sent twice.
   */
  async subscribe(message: WsPlugMessage): Promise<void> {
    const { connection } = message;
    const result = await this._within(message.type, () => {
      const refusal = this._refusal(connection);
      if (refusal !== undefined) {
        return refusal;
      }
      const read = this._read(message.data, true);
      if (typeof read === 'string') {
        return new InvalidLiveMessageError({ field: read });
      }
      const subscriptions: Subscription[] = [];
      for (const topic of read.topics) {
        const declared = this._options.topics[topic];
        if (declared === undefined) {
          return new LiveTopicNotFoundError({ topic });
        }
        const { action, resource } = declared.permission;
        if (!permissionCheck.has(action, resource)) {
          return new LiveSubscriptionForbiddenError({ topic });
        }
        const room = this._roomOf(topic, declared, this._isolation(declared));
        if (room === undefined) {
          return new LiveSubscriptionForbiddenError({ topic });
        }
        const since = typeof read.since === 'string' ? read.since : read.since?.[topic];
        subscriptions.push({ topic, room, since });
      }
      return subscriptions;
    });
    if (!Array.isArray(result)) {
      wsMetrics.handled(message.type, 'error');
      message.answer(result);
      return;
    }
    wsMetrics.handled(message.type, 'ok');
    const answer: LiveTopics = { topics: result.map((s) => s.topic) };
    message.answer({ data: answer });
    for (const { topic, room, since } of result) {
      this._resume(connection, topic, room, since);
      connection.join(room);
    }
  }

  /** Unsubscribes the connection from topics: it leaves their rooms, of any isolation. */
  async unsubscribe(message: WsPlugMessage): Promise<void> {
    const { connection } = message;
    const result = await this._within(message.type, () => {
      const refusal = this._refusal(connection);
      if (refusal !== undefined) {
        return refusal;
      }
      const read = this._read(message.data, false);
      if (typeof read === 'string') {
        return new InvalidLiveMessageError({ field: read });
      }
      const unknown = read.topics.find((t) => this._options.topics[t] === undefined);
      return unknown === undefined
        ? [...read.topics]
        : new LiveTopicNotFoundError({ topic: unknown });
    });
    if (!Array.isArray(result)) {
      wsMetrics.handled(message.type, 'error');
      message.answer(result);
      return;
    }
    for (const topic of result) {
      const own = `${ROOM_PREFIX}${topic}`;
      for (const room of [...connection.rooms]) {
        if (room === own || room.startsWith(`${own}#`)) {
          connection.leave(room);
        }
      }
    }
    wsMetrics.handled(message.type, 'ok');
    const answer: LiveTopics = { topics: [...result] };
    message.answer({ data: answer });
  }

  /**
   * Runs the checks of a message in a fork of the connection's context (its permissions and its
   * isolation are there), with the message's type as its `event`; an error becomes the answer.
   */
  private _within<T>(
    type: string,
    check: () => T | Error,
  ): Promise<T | ReturnType<typeof liveAnswers.error>> {
    return Promise.resolve(
      asl.fork('ws', () => {
        wsCall.set('event', type);
        callHandler.set('source', type);
        const result = check();
        return result instanceof Error ? liveAnswers.error(result) : result;
      }),
    );
  }

  /** Why a connection may not subscribe: it has not authenticated (401). */
  private _refusal(connection: WsPlugConnection): Error | undefined {
    return connection.isAuthenticated ? undefined : new UnauthenticatedConnectionError();
  }

  /**
   * The topics and `since` of a `subscribe` (`withSince`) or an `unsubscribe`, or the first field
   * that is not valid.
   */
  private _read(
    data: unknown,
    withSince: boolean,
  ):
    | { readonly topics: readonly string[]; readonly since?: string | Record<string, string> }
    | string {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return 'data';
    }
    const { topics, since } = data as Record<string, unknown>;
    if (
      !Array.isArray(topics) ||
      topics.length === 0 ||
      topics.length > this.topics.length ||
      !topics.every((t) => typeof t === 'string')
    ) {
      return 'topics';
    }
    const unique = [...new Set(topics)];
    if (since === undefined) {
      return { topics: unique };
    }
    if (!withSince) {
      return 'since';
    }
    if (this._isPosition(since)) {
      return { topics: unique, since };
    }
    if (
      typeof since === 'object' &&
      since !== null &&
      !Array.isArray(since) &&
      Object.values(since).every((p) => this._isPosition(p))
    ) {
      return { topics: unique, since: since as Record<string, string> };
    }
    return 'since';
  }

  private _isPosition(value: unknown): value is string {
    return typeof value === 'string' && value !== '' && value.length <= MAX_POSITION_LENGTH;
  }

  /** The isolation values of the caller, for the names of a topic. */
  private _isolation(declared: WsLiveTopic): Readonly<Record<string, string | undefined>> {
    if ((declared.isolation ?? []).length === 0) {
      return {};
    }
    return this._options.isolationOf?.() ?? {};
  }

  /**
   * The room of a topic and isolation values: `live:<topic>`, with `#name=value&...` for the
   * topic's isolation names; `undefined` when a value is missing.
   */
  private _roomOf(
    topic: string,
    declared: WsLiveTopic,
    values: Readonly<Record<string, string | undefined>>,
  ): string | undefined {
    const names = [...(declared.isolation ?? [])].sort();
    const parts: string[] = [];
    for (const name of names) {
      const value = values[name];
      if (typeof value !== 'string' || value === '') {
        return undefined;
      }
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`);
    }
    return parts.length === 0
      ? `${ROOM_PREFIX}${topic}`
      : `${ROOM_PREFIX}${topic}#${parts.join('&')}`;
  }

  /**
   * Sends the events of a room after `since`, or `resync` when the buffer no longer has `since`;
   * nothing without `since`.
   */
  private _resume(
    connection: WsPlugConnection,
    topic: string,
    room: string,
    since: string | undefined,
  ): void {
    if (since === undefined) {
      return;
    }
    const missed = this._buffer.after(room, since);
    if (missed === undefined) {
      const resync: LiveResync = { topic };
      connection.send('resync', resync);
      return;
    }
    for (const event of missed) {
      connection.send(topic, event.data, { position: event.position });
    }
  }

  /** The record of an event: its `id` (a text or a number), `revision` and `isolation`. */
  private _eventOf(
    data: unknown,
  ):
    | { readonly data: LiveEventData; readonly isolation?: Readonly<Record<string, unknown>> }
    | undefined {
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return undefined;
    }
    const { id, revision, isolation } = data as Record<string, unknown>;
    const text = typeof id === 'number' && Number.isFinite(id) ? String(id) : id;
    if (typeof text !== 'string' || text === '') {
      return undefined;
    }
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      return undefined;
    }
    if (
      isolation !== undefined &&
      (typeof isolation !== 'object' || isolation === null || Array.isArray(isolation))
    ) {
      return undefined;
    }
    return {
      data: { id: text, revision },
      ...(isolation === undefined ? {} : { isolation: isolation as Record<string, unknown> }),
    };
  }
}
