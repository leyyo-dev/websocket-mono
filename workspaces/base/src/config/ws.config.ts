import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * The authentication of WebSocket connections, from the environment; `.ws({ authTimeoutMs,
 * isAuthRequired })` of the setup wins over it.
 *
 * - `WS_AUTH_TIMEOUT_MS`: how long a connection has to authenticate with an `auth` message before
 *   it is closed (1008); `0` (the default) waits without end.
 * - `WS_IS_AUTH_REQUIRED`: whether a connection that has not authenticated is refused every
 *   message but `auth` and `ping` and gets no sends, broadcasts or room messages; off by default.
 */
@Config(FQN.of('WsConfig'), {
  prefix: 'WS',
  validate: (values) => typeof values['authTimeoutMs'] === 'number' && values['authTimeoutMs'] >= 0,
})
export class WsConfig {
  @Field('leyyo.core.Integer') authTimeoutMs = 0;
  @Field('boolean') isAuthRequired = false;
}
