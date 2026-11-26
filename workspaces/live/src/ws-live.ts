import { DeveloperError } from '@leyyo/core';
import type { WsPlug, WsPlugCatalog, WsPlugHost, WsPlugMessage } from '@leyyo/websocket';
import type { LiveMessageType } from '@leyyo/websocket-types';
import { liveCatalog } from './live-catalog.ts';
import { LiveCalls } from './live-calls.ts';
import { LiveEvents, type WsLiveEvents } from './live-events.ts';

/** A topic: dotted kebab-case, at least `<domain>.<event>` (the leyyo `nam.9` rule). */
const TOPIC = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;

/** An isolation name: a field name of the record. */
const ISOLATION_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** What Live does on a WebSocket server; each direction on its own. */
export interface WsLiveOptions {
  /**
   * Up: the `http` message calls the service's HTTP routes through the socket, as the
   * connection's caller; off by default. A connection that sends `http` before it authenticated is
   * closed (`WS_AUTH_CLOSE_CODE`).
   */
  readonly calls?: boolean;
  /** Down: the events of the declared topics, to the connections that subscribed to them. */
  readonly events?: WsLiveEvents;
}

/**
 * Live on a WebSocket server, a plug of `.ws({ plugs: [wsLive({ calls: true, events })] })`: calls
 * up (`http`), events down (`subscribe`, `unsubscribe`, `resync`). A server without it works as
 * it did.
 */
export interface WsLive extends WsPlug {
  /** Whether the calls are on. */
  readonly hasCalls: boolean;
  /** The topics a client may subscribe to; empty without events. */
  readonly topics: readonly string[];
  /**
   * What it takes and sends with the JSON Schemas of their data, the topics with their permission
   * and isolation: the AsyncAPI document of leyyo/doc-mono reads it from `plugs` of the `ws`
   * provider, and the server reports the types and topics as call endpoints.
   */
  readonly catalog: WsPlugCatalog;
}

class WsLiveImpl implements WsLive {
  readonly name = 'live';
  readonly types: readonly LiveMessageType[];
  readonly catalog: WsPlugCatalog;
  private readonly _calls: LiveCalls | undefined;
  private readonly _events: LiveEvents | undefined;
  private _isMounted = false;

  constructor(options: WsLiveOptions) {
    if (options.calls !== true && options.events === undefined) {
      throw new DeveloperError(
        'leyyo.websocket.live.nothing-on',
        'Live has neither calls nor events; turn one of them on',
        {
          hint: 'Live takes calls up (http) and sends events down (subscribe); a plug with neither would only reserve its message types.',
          fix: "Turn a direction on: wsLive({ calls: true }), wsLive({ events: { topics: { 'user.record-updated': { permission: { action: 'list', resource: 'app.User' } } } } }), or both.",
        },
      );
    }
    if (options.events !== undefined) {
      this._check(options.events);
    }
    this._calls = options.calls === true ? new LiveCalls() : undefined;
    this._events = options.events === undefined ? undefined : new LiveEvents(options.events);
    this.types = [
      ...(this._calls === undefined ? [] : (['http'] as const)),
      ...(this._events === undefined ? [] : (['subscribe', 'unsubscribe'] as const)),
    ];
    this.catalog = liveCatalog.of(options.calls === true, options.events?.topics);
  }

  get hasCalls(): boolean {
    return this._calls !== undefined;
  }

  get topics(): readonly string[] {
    return this._events?.topics ?? [];
  }

  get expiryGraceMs(): number {
    return this._calls?.expiryGraceMs ?? 0;
  }

  mount(host: WsPlugHost): void {
    if (this._isMounted) {
      throw new DeveloperError(
        'leyyo.websocket.live.mounted',
        'This Live plug is mounted already; give each WebSocket server its own wsLive()',
        {
          provider: host.label,
          hint: 'A plug keeps the state of one server (its buffer, the needs of the hub).',
          fix: 'Call wsLive(...) once per server: .ws({ plugs: [wsLive({ calls: true })] }).',
        },
      );
    }
    if (!host.hasAuthenticate) {
      throw new DeveloperError(
        'leyyo.websocket.live.no-authenticate',
        `Live on the WebSocket server ${host.label} needs an @OnAuthenticate handler`,
        {
          provider: host.label,
          hint: 'Live calls and events run as the caller of the connection, who authenticates with an auth message that the @OnAuthenticate handlers verify; without one no connection could ever call or subscribe.',
          fix: 'Add a verifying handler to a WebSocket controller:\n@OnAuthenticate() @Authenticate() authenticated(): void {}',
        },
      );
    }
    this._calls?.mount(host);
    this._events?.mount(host);
    this._isMounted = true;
  }

  async receive(message: WsPlugMessage): Promise<void> {
    if (message.type === 'http') {
      await this._calls?.receive(message);
    } else if (message.type === 'subscribe') {
      await this._events?.subscribe(message);
    } else if (message.type === 'unsubscribe') {
      await this._events?.unsubscribe(message);
    }
  }

  close(): Promise<void> {
    this._events?.close();
    this._isMounted = false;
    return Promise.resolve();
  }

  /**
   * Checks the declared topics.
   * @throws {DeveloperError} `leyyo.websocket.live.no-topics`, `leyyo.websocket.live.invalid-topic`,
   * `leyyo.websocket.live.invalid-permission`, `leyyo.websocket.live.no-isolation-reader`.
   */
  private _check(events: WsLiveEvents): void {
    if (Object.keys(events.topics).length === 0) {
      throw new DeveloperError(
        'leyyo.websocket.live.no-topics',
        'Live events need at least one topic a client may subscribe to',
        {
          hint: 'Only the declared topics are taken from the hub and may be subscribed; without one the events direction does nothing.',
          fix: "Declare the topics: wsLive({ events: { topics: { 'user.record-updated': { permission: { action: 'list', resource: 'app.User' } } } } }), or leave events out.",
        },
      );
    }
    for (const [topic, declared] of Object.entries(events.topics)) {
      if (!TOPIC.test(topic)) {
        throw new DeveloperError(
          'leyyo.websocket.live.invalid-topic',
          `A live topic is dotted kebab-case such as 'user.record-updated', not '${topic}'`,
          {
            topic,
            hint: 'A live topic is a topic of the hub and the type of its events on the socket: <domain>.<event> in kebab-case, as the lifecycle topics of an entity are.',
            fix: "Name the topic <domain>.<event>: 'user.record-updated'.",
          },
        );
      }
      const { action, resource } = declared.permission;
      if (action.trim() === '' || resource?.trim() === '') {
        throw new DeveloperError(
          'leyyo.websocket.live.invalid-permission',
          action.trim() === ''
            ? `The live topic ${topic} needs the action a subscriber must be allowed`
            : `The resource of the live topic ${topic} is blank; give its FQN or leave it out`,
          {
            topic,
            action,
            ...(resource === undefined ? {} : { resource }),
            hint: 'A connection gets the events of a topic only when its caller may list its records; permissionCheck.has(action, resource) of @leyyo/core decides.',
            fix: "Give the permission with a non-blank action and, when it has one, the FQN of the resource: { permission: { action: 'list', resource: 'app.User' } }; leave resource out for an action of the service.",
          },
        );
      }
      const names = declared.isolation ?? [];
      const wrong = names.find((n) => !ISOLATION_NAME.test(n));
      if (wrong !== undefined) {
        throw new DeveloperError(
          'leyyo.websocket.live.invalid-topic',
          `The isolation name '${wrong}' of the live topic ${topic} is not a field name`,
          {
            topic,
            isolation: wrong,
            hint: "The isolation names of a topic are those its events carry in their data's isolation (tenant).",
            fix: "Name the isolation as the entity does: { isolation: ['tenant'] }.",
          },
        );
      }
      if (names.length > 0 && events.isolationOf === undefined) {
        throw new DeveloperError(
          'leyyo.websocket.live.no-isolation-reader',
          `The live topic ${topic} is isolated by ${names.join(', ')}, but nothing reads the caller's values`,
          {
            topic,
            isolation: names,
            hint: 'A connection gets only the events of its own isolation (tenant); isolationOf reads its values in the connection context.',
            fix: 'Tell Live where the values are: wsLive({ events: { topics, isolationOf: () => ({ tenant: asl.get(TENANT) }) } }).',
          },
        );
      }
    }
  }
}

/**
 * The Live plug of a WebSocket server: `.ws({ plugs: [wsLive({ calls: true, events })] })`. Each
 * server takes its own.
 * @throws {DeveloperError} `leyyo.websocket.live.nothing-on` without calls and events, and the
 * checks of the topics.
 */
export function wsLive(options: WsLiveOptions): WsLive {
  return new WsLiveImpl(options);
}
