import { DeveloperError, systemInfo } from '@leyyo/core';
import { pubSubs, type PubSub, type Subscription } from '@leyyo/pubsub';
import type { WsRelay, WsRelayMessage } from '@leyyo/websocket';

/** Options of `pubSubRelay`. */
export interface PubSubRelayOptions {
  /** The pub/sub connection, by its name or itself; `default` when left out. */
  readonly pubsub?: string | PubSub;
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
export class PubSubRelay implements WsRelay {
  private readonly _options: PubSubRelayOptions;
  private _connection: PubSub | undefined;
  private _subscription: Subscription | undefined;

  /** Takes the connection and the channel. */
  constructor(options: PubSubRelayOptions = {}) {
    this._options = options;
  }

  /** The channel of the service. */
  get channel(): string {
    return this._options.channel ?? `${this._service()}.ws-message-sent`;
  }

  /**
   * Subscribes to the channel; the pub/sub connection is open by then (it opens at bootstrap).
   * @throws {DeveloperError} `leyyo.pubsub.not-found` when there is no connection of the name, and
   * the checks of `subscribe`.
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
        { channel: this.channel },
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

  private _resolve(): PubSub {
    const given = this._options.pubsub;
    return given === undefined || typeof given === 'string' ? pubSubs.get(given) : given;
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
 * The relay of `.ws({ relay: pubSubRelay() })`: broadcasts and room messages reach the connections
 * of every pod through a pub/sub connection (`default`, or `pubSubRelay({ pubsub: 'events' })`).
 */
export function pubSubRelay(options: PubSubRelayOptions = {}): PubSubRelay {
  return new PubSubRelay(options);
}
