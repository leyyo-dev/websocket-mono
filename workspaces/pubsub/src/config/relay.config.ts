import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * The keys the relay signs its messages with, read from `WS_RELAY_*`: with `WS_RELAY_KEY` every
 * message a pod publishes is signed (HMAC-SHA256, `hubSigning` of `@leyyo/core`) and a message
 * without a valid signature is dropped, so whoever can publish on the pub/sub channel cannot push
 * messages to the browsers. Without it the relay does not start (`DeveloperError`
 * `leyyo.websocket.pubsub.missing-relay-key`), unless `WS_RELAY_IS_UNSIGNED_ALLOWED=true` (or the
 * option `isUnsignedAllowed`) lets it take unsigned messages, with a developer warning at start
 * (`leyyo.websocket.pubsub.relay.unsigned`): only for a single-tenant private network.
 */
@Config(FQN, { prefix: 'WS_RELAY' })
export class WsRelayConfig {
  /** `WS_RELAY_KEY`: the key of the pods of the service, at least 32 bytes. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  key: string | undefined;
  /** `WS_RELAY_PREVIOUS_KEY`: the key before it, still accepted while a rotation runs. */
  @Field('leyyo.core.PlainText | undefined')
  @Secret()
  previousKey: string | undefined;
  /**
   * `WS_RELAY_IS_UNSIGNED_ALLOWED`: lets a relay without `WS_RELAY_KEY` start and take unsigned
   * messages (with a developer warning); `false` by default, so a relay without a key is refused.
   * Only for a single-tenant private network where nothing but the pods can publish on the channel.
   */
  @Field('boolean | undefined')
  isUnsignedAllowed: boolean | undefined;
}
