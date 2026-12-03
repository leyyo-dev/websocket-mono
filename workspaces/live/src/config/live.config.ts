import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * The settings of Live (`WS_LIVE_*`): the headers of the calls up, the grace at the expiry of a
 * connection's token, and the buffer of the events down.
 */
@Config(FQN.of('LiveConfig'), {
  prefix: 'WS_LIVE',
  validate: (values) =>
    ['callMaxHeaders', 'callMaxHeaderBytes', 'expiryGraceMs', 'bufferMs'].every(
      (key) => typeof values[key] === 'number' && values[key] >= 0,
    ) &&
    typeof values['bufferSize'] === 'number' &&
    values['bufferSize'] >= 1,
})
export class LiveConfig {
  /**
   * The headers an `http` message may set itself (`WS_LIVE_CALL_HEADERS`, any case), as a bulk
   * entry may; another one is answered with 400 (`LiveHeaderNotAllowedError`). The headers of who
   * the caller is and where the call comes from (`authorization`, `cookie`, `host`, `forwarded`,
   * `dpop`, `baggage`, ...; `virtualCallHeaders` of `@leyyo/common-http`) can never be listed: the
   * mount fails (`leyyo.websocket.live.header-not-allowable`), so every call runs as the
   * connection's caller.
   */
  @Field('List<leyyo.core.PlainText>')
  callHeaders: string[] = [
    'accept',
    'accept-language',
    'if-match',
    'if-none-match',
    'if-modified-since',
    'if-unmodified-since',
    'idempotency-key',
    'prefer',
  ];
  /**
   * More headers no `http` message may ever set, beside the fixed ones
   * (`WS_LIVE_CALL_DENIED_HEADERS`, any case): the header of a gateway that is renamed, another
   * header a proxy writes.
   */
  @Field('List<leyyo.core.PlainText>')
  callDeniedHeaders: string[] = [];
  /** The most headers an `http` message may set (`WS_LIVE_CALL_MAX_HEADERS`); more is 431. */
  @Field('leyyo.core.Integer')
  callMaxHeaders = 20;
  /**
   * The most bytes of the names and values of an `http` message's headers
   * (`WS_LIVE_CALL_MAX_HEADER_BYTES`); more is 431.
   */
  @Field('leyyo.core.Integer')
  callMaxHeaderBytes = 8192;
  /**
   * The cookies of the upgrade request the calls get (`WS_LIVE_INHERITED_COOKIES`, by name); none
   * by default: a connection authenticates with its `auth` message, never with cookies.
   */
  @Field('List<leyyo.core.PlainText>')
  inheritedCookies: string[] = [];
  /**
   * How long a connection whose token expired keeps its running calls (`WS_LIVE_EXPIRY_GRACE_MS`):
   * it takes no new message, the calls running get this long to answer, then it closes
   * (`WS_AUTH_CLOSE_CODE`). Only with the calls on.
   */
  @Field('leyyo.core.Integer')
  expiryGraceMs = 5000;
  /**
   * The most events the buffer of one room (a topic and an isolation) keeps for `since`
   * (`WS_LIVE_BUFFER_SIZE`); the oldest go first.
   */
  @Field('leyyo.core.Integer')
  bufferSize = 100;
  /**
   * How long the buffer keeps an event for `since` (`WS_LIVE_BUFFER_MS`); a client away longer gets
   * `resync`. `0` keeps none: every `since` is answered with `resync`.
   */
  @Field('leyyo.core.Integer')
  bufferMs = 120_000;
}
