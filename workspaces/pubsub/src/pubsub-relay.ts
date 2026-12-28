import {
  config,
  container,
  DeveloperError,
  developerWarnings,
  hubSigning,
  logger,
  systemInfo,
  Token,
  type HubSigningKeys,
} from '@leyyo/core';
import { PubsubBase, pubsubs, type Subscription } from '@leyyo/pubsub';
import type { WsRelay, WsRelayMessage } from '@leyyo/websocket';
import { WsRelayConfig } from './config/relay.config.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('PubsubRelay'));

/** How often a dropped relay message is warned about at most. */
const DROP_WARN_MS = 60_000;

/** Options of `pubsubRelay`. */
export interface PubsubRelayOptions {
  /** The pub/sub connection, by its name, a DI token or itself (`prv.6.3`); `main` when left out. */
  readonly pubsub?: string | Token<PubsubBase> | PubsubBase;
  /**
   * The channel the pods of the service share; `<service>.ws-message-sent` by default, the
   * service name from `systemInfo`.
   */
  readonly channel?: string;
  /**
   * Lets the relay start without `WS_RELAY_KEY` and take unsigned messages, with a developer
   * warning (`leyyo.websocket.pubsub.relay.unsigned`); over `WS_RELAY_IS_UNSIGNED_ALLOWED`, `false`
   * by default. Only for a single-tenant private network where nothing but the pods of the service
   * can publish on the channel.
   */
  readonly isUnsignedAllowed?: boolean;
}

/**
 * A `WsRelay` on a pub/sub connection of `@leyyo/pubsub`: every pod of the service publishes its
 * broadcasts and room messages to one channel and sends what arrives there to its own
 * connections. Delivery is at most once, like the sockets themselves. With `WS_RELAY_KEY`
 * (`WsRelayConfig`) every message is signed, and one without a valid signature is dropped.
 * Without it the relay does not start (`leyyo.websocket.pubsub.missing-relay-key`): whoever can
 * publish on the channel could push messages to every browser. `isUnsignedAllowed` (or
 * `WS_RELAY_IS_UNSIGNED_ALLOWED=true`) opts in to an unsigned relay, which starts with a developer
 * warning (`leyyo.websocket.pubsub.relay.unsigned`).
 */
export class PubsubRelay implements WsRelay {
  private readonly _options: PubsubRelayOptions;
  private _connection: PubsubBase | undefined;
  private _subscription: Subscription | undefined;
  private _startup: AbortController | undefined;
  /** When a dropped message was warned about last. */
  private _warnedAt = 0;

  /** Takes the connection and the channel. */
  constructor(options: PubsubRelayOptions = {}) {
    this._options = options;
  }

  /** The channel of the service. */
  get channel(): string {
    return this._options.channel ?? `${this._service()}.ws-message-sent`;
  }

  /**
   * Subscribes to the channel; the pub/sub connection is open by then (it opens at bootstrap).
   * @throws {DeveloperError} `leyyo.websocket.pubsub.missing-relay-key` without `WS_RELAY_KEY`
   * unless an unsigned relay is allowed, `leyyo.pubsub.not-found` when there is no connection of
   * the name, `leyyo.websocket.pubsub.not-a-pubsub` for a token of something else, and the checks
   * of `subscribe`.
   */
  async start(deliver: (message: WsRelayMessage) => void, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (this._keys().current === undefined) {
      this._checkUnsigned();
    }
    const connection = this._resolve();
    const previous = this._subscription;
    this._subscription = undefined;
    this._connection = undefined;
    const controller = new AbortController();
    this._startup?.abort();
    this._startup = controller;
    const startup =
      signal === undefined ? controller.signal : AbortSignal.any([controller.signal, signal]);
    const cancelled = Promise.withResolvers<never>();
    const onAbort = (): void => {
      cancelled.reject(startup.reason);
    };
    startup.addEventListener('abort', onAbort, { once: true });
    const admission = { signal: startup };
    const opening = Promise.resolve().then(async () => {
      await previous?.stop();
      startup.throwIfAborted();
      return connection.subscribe<WsRelayMessage>({
        ...admission,
        channels: this.channel,
        handler: async (message) => {
          const isCancelled = (): boolean => startup.aborted;
          if (isCancelled()) {
            return;
          }
          // The check is async (WebCrypto); the subscription hands the next message after it.
          const opened = await hubSigning.open(this.channel, message.data, this._keys());
          if (isCancelled()) {
            return;
          }
          if (opened.ok) {
            deliver(opened.data as WsRelayMessage);
          } else {
            this._dropped(opened.reason);
          }
        },
      });
    });
    try {
      const subscription = await Promise.race([opening, cancelled.promise]);
      startup.throwIfAborted();
      this._subscription = subscription;
      this._connection = connection;
    } catch (error) {
      if (startup.aborted) {
        // Older Pub/Sub builds may still return a subscription after cancellation.
        void opening
          .then(
            (late) => late.stop(),
            () => undefined,
          )
          .catch((cleanup: unknown) => {
            log.warn('a cancelled relay subscription could not be stopped', cleanup);
          });
      }
      if (this._startup === controller) {
        this._startup = undefined;
      }
      throw error;
    } finally {
      startup.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Publishes a message to every pod, this one included.
   * @throws {DeveloperError} `leyyo.websocket.pubsub.not-started` before `start`.
   */
  async publish(message: WsRelayMessage): Promise<void> {
    if (this._connection === undefined) {
      throw new DeveloperError(
        'leyyo.websocket.pubsub.not-started',
        'The relay publishes once the WebSocket server has started it',
        {
          channel: this.channel,
          hint: 'The WebSocket server starts its relay when it mounts and publishes through it; a relay publishes only after that start.',
          fix: "Give the relay to the ws provider and send through the server: WsLibProvider.create().ws({ path: '/ws', relay: pubsubRelay() }).attach(); then wsServer.broadcast(type, data) or wsServer.toRoom(room, type, data) once the application is ready, never relay.publish(...) directly.",
        },
      );
    }
    const keys = this._keys();
    const data =
      keys.current === undefined ? message : await hubSigning.sign(this.channel, message, keys);
    await this._connection.publish(this.channel, { data });
  }

  /** Unsubscribes. */
  async stop(): Promise<void> {
    this._startup?.abort();
    this._startup = undefined;
    const subscription = this._subscription;
    this._subscription = undefined;
    this._connection = undefined;
    await subscription?.stop();
  }

  /**
   * The keys of `WsRelayConfig`; none while the config is not loaded or without `WS_RELAY_KEY`
   * (never `HUB_SIGNING_KEY` in its place).
   * @throws {DeveloperError} `leyyo.core.hub.signing-key-short` for a key under 32 bytes.
   */
  private _keys(): HubSigningKeys {
    if (!config.isLoaded) {
      return {};
    }
    const { key, previousKey } = config.get(WsRelayConfig);
    if (key === undefined || key === '') {
      return {};
    }
    return hubSigning.keysOf({ current: key, previous: previousKey });
  }

  /**
   * Lets a relay without a key start only when an unsigned relay is allowed, with a developer
   * warning then.
   * @throws {DeveloperError} `leyyo.websocket.pubsub.missing-relay-key` otherwise.
   */
  private _checkUnsigned(): void {
    const isAllowed =
      this._options.isUnsignedAllowed ??
      (config.isLoaded ? config.get(WsRelayConfig).isUnsignedAllowed : undefined) ??
      false;
    if (!isAllowed) {
      throw new DeveloperError(
        'leyyo.websocket.pubsub.missing-relay-key',
        'The WebSocket relay needs WS_RELAY_KEY to sign its messages',
        {
          channel: this.channel,
          hint: 'Without a key every message on the relay channel would reach the browsers, also one that something other than the pods of the service published; so a relay without a key does not start.',
          fix: 'Set WS_RELAY_KEY to a secret of at least 32 bytes, the same on every pod of the service (WS_RELAY_PREVIOUS_KEY during a rotation). Only on a single-tenant private network where nothing but the pods can publish on the channel, opt in to an unsigned relay: WS_RELAY_IS_UNSIGNED_ALLOWED=true, or pubsubRelay({ isUnsignedAllowed: true }).',
        },
      );
    }
    developerWarnings.warn(
      'leyyo.websocket.pubsub.relay.unsigned',
      'The WebSocket relay takes unsigned messages: WS_RELAY_KEY is not set',
      {
        channel: this.channel,
        hint: 'An unsigned relay was allowed (isUnsignedAllowed or WS_RELAY_IS_UNSIGNED_ALLOWED): every message on the relay channel reaches the browsers, also one that something other than the pods of the service published.',
        fix: 'Set WS_RELAY_KEY to a secret of at least 32 bytes, the same on every pod of the service (WS_RELAY_PREVIOUS_KEY during a rotation), and drop the opt-in.',
      },
    );
  }

  /** Warns about a dropped message, at most once a minute. */
  private _dropped(reason: string): void {
    const now = Date.now();
    if (now - this._warnedAt >= DROP_WARN_MS) {
      this._warnedAt = now;
      log.warn('a relay message without a valid signature is dropped', {
        channel: this.channel,
        reason,
      });
    }
  }

  private _resolve(): PubsubBase {
    const given = this._options.pubsub;
    if (given === undefined || typeof given === 'string') {
      return pubsubs.get(given);
    }
    const value: unknown = given instanceof Token ? container.get(given) : given;
    if (!(value instanceof PubsubBase)) {
      throw new DeveloperError(
        'leyyo.websocket.pubsub.not-a-pubsub',
        'The relay needs a pub/sub connection of @leyyo/pubsub',
        {
          ...(given instanceof Token ? { token: given.toString() } : {}),
          hint: 'The relay sends through a PubsubBase connection of @leyyo/pubsub; the pubsub option names one, or gives it or its DI token.',
          fix: "Pass a pub/sub connection: pubsubRelay({ pubsub: 'events' }) by its name, pubsubRelay() for the main one, or a token whose value is a PubsubBase (e.g. PubsubRedis.create().configure(...).attach()).",
        },
      );
    }
    // `instanceof` gives the class's type parameters as `any`; the relay needs none of them.
    return value as PubsubBase;
  }

  /** The service name as one kebab-case segment of a channel. */
  private _service(): string {
    const name = (systemInfo.serviceName ?? 'service')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return name === '' ? 'service' : name;
  }
}

/**
 * The relay of `.ws({ relay: pubsubRelay() })`: broadcasts and room messages reach the connections
 * of every pod through a pub/sub connection (`main`, or `pubsubRelay({ pubsub: 'events' })`).
 */
export function pubsubRelay(options: PubsubRelayOptions = {}): PubsubRelay {
  return new PubsubRelay(options);
}
