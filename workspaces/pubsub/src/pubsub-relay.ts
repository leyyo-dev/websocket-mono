import { container, DeveloperError, systemInfo, Token } from '@leyyo/core';
import { PubsubBase, pubsubs, type Subscription } from '@leyyo/pubsub';
import type { WsRelay, WsRelayMessage } from '@leyyo/websocket';

/** Options of `pubsubRelay`. */
export interface PubsubRelayOptions {
  /** The pub/sub connection, by its name, a DI token or itself (`prv.6.3`); `main` when left out. */
  readonly pubsub?: string | Token<PubsubBase> | PubsubBase;
  /**
   * The channel the pods of the service share; `<service>.ws-message-sent` by default, the
   * service name from `systemInfo`.
   */
  readonly channel?: string;
}

/**
 * A `WsRelay` on a pub/sub connection of `@leyyo/pubsub`: every pod of the service publishes its
 * broadcasts and room messages to one channel and sends what arrives there to its own
 * connections. Delivery is at most once, like the sockets themselves.
 */
export class PubsubRelay implements WsRelay {
  private readonly _options: PubsubRelayOptions;
  private _connection: PubsubBase | undefined;
  private _subscription: Subscription | undefined;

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
   * @throws {DeveloperError} `leyyo.pubsub.not-found` when there is no connection of the name,
   * `leyyo.websocket.pubsub.not-a-pubsub` for a token of something else, and the checks of
   * `subscribe`.
   */
  async start(deliver: (message: WsRelayMessage) => void): Promise<void> {
    const connection = this._resolve();
    this._subscription = await connection.subscribe<WsRelayMessage>({
      channels: this.channel,
      handler: (message) => {
        deliver(message.data);
        return Promise.resolve();
      },
    });
    this._connection = connection;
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
    await this._connection.publish(this.channel, { data: message });
  }

  /** Unsubscribes. */
  async stop(): Promise<void> {
    const subscription = this._subscription;
    this._subscription = undefined;
    this._connection = undefined;
    await subscription?.stop();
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
