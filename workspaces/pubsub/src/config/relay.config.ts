import { Config, Field, Secret } from '@leyyo/core';

/**
 * The keys the relay signs its messages with, read from `WS_RELAY_*`: with `WS_RELAY_KEY` every
 * message a pod publishes is signed (HMAC-SHA256, `hubSigning` of `@leyyo/core`) and a message
 * without a valid signature is dropped, so whoever can publish on the pub/sub channel cannot push
 * messages to the browsers. Without it messages go and are taken unsigned, and the relay warns at
 * start (`leyyo.websocket.pubsub.unsigned-relay`); set it outside local development.
 */
@Config('leyyo.websocket.pubsub.WsRelayConfig', { prefix: 'WS_RELAY' })
export class WsRelayConfig {
  /** `WS_RELAY_KEY`: the key of the pods of the service, at least 32 bytes. */
  @Field('text | undefined') @Secret() key: string | undefined;
  /** `WS_RELAY_PREVIOUS_KEY`: the key before it, still accepted while a rotation runs. */
  @Field('text | undefined') @Secret() previousKey: string | undefined;
}
