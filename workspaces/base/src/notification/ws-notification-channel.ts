import type { NotificationChannel, NotificationDelivery } from '@leyyo/entity';
import { wsServer } from '../ws/server.ts';

/** How `WsNotificationChannel` sends. */
export interface WsNotificationChannelOptions {
  /** Its name, which notifications and recipients choose it by; `websocket` by default. */
  readonly name?: string;
  /** The type of the message the client gets; `notification` by default. */
  readonly type?: string;
  /**
   * The room the recipient's connections join; `users.{recipient.id}` by default, the room the
   * `@OnAuthenticate` handler of the README joins.
   */
  readonly roomOf?: (recipient: NotificationDelivery['recipient']) => string;
}

/** What the client gets: the delivery without its channel and address. */
export interface WsNotificationMessage {
  /** The delivery's id: a delivery the outbox hands over twice comes with the same id. */
  readonly id: string;
  /** The name of the notification (`velo.shop.OrderShipped`). */
  readonly notification: string;
  /** What the notification renders for the channel (`render('websocket', recipient)`). */
  readonly content: NotificationDelivery['content'];
  /** The FQN of the entity whose hook sent it. */
  readonly entity: string;
  /**
   * When it was sent (ISO 8601).
   * @see ISO 8601
   */
  readonly createdAt: string;
}

/**
 * Sends the notifications of `@leyyo/entity` (entity-23) to the recipient's open sockets: a
 * `NotificationChannel` that the application adds with `notifier.use(new WsNotificationChannel())`.
 * A delivery goes to the room of its recipient (`wsServer.toRoom`), so it reaches the recipient's
 * connections on every pod through the relay; a recipient with no open connection gets nothing,
 * as a socket keeps nothing (an inbox channel keeps it).
 */
export class WsNotificationChannel implements NotificationChannel {
  readonly name: string;
  private readonly _type: string;
  private readonly _roomOf: (recipient: NotificationDelivery['recipient']) => string;

  constructor(options: WsNotificationChannelOptions = {}) {
    this.name = options.name ?? 'websocket';
    this._type = options.type ?? 'notification';
    this._roomOf = options.roomOf ?? ((r) => `users.${r.id}`);
  }

  /**
   * Sends one delivery to the room of its recipient.
   * @throws {DeveloperError} `leyyo.websocket.invalid-type` for a type that is not dotted
   * kebab-case, from `wsServer.toRoom`.
   */
  async send(delivery: NotificationDelivery): Promise<void> {
    const message: WsNotificationMessage = {
      id: delivery.id,
      notification: delivery.notification,
      content: delivery.content,
      entity: delivery.entity,
      createdAt: delivery.createdAt,
    };
    await wsServer.toRoom(this._roomOf(delivery.recipient), this._type, message);
  }
}
