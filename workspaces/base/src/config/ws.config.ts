import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** The close codes the server takes from its settings. */
export interface CloseCodeCheck {
  /**
   * Whether `code` may close a connection for its credentials: 1008 (policy violation) or a code
   * of the range WebSocket leaves to applications, 3000-4999 (4401 by custom).
   * @see RFC 6455 7.4.2
   */
  isAuthCode(code: unknown): boolean;
}

class CloseCodeCheckImpl implements CloseCodeCheck {
  isAuthCode(code: unknown): boolean {
    return (
      typeof code === 'number' &&
      Number.isSafeInteger(code) &&
      (code === 1008 || (code >= 3000 && code <= 4999))
    );
  }
}

/** The close code checks of the server; not exported from the package. */
export const closeCodeCheck: CloseCodeCheck = new CloseCodeCheckImpl();

/**
 * The authentication of WebSocket connections and the closing of handlers without security, from
 * the environment; `.ws({ authTimeoutMs,
 * isAuthRequired })` of the setup wins over it.
 *
 * - `WS_AUTH_TIMEOUT_MS`: how long a connection has to authenticate with an `auth` message before
 *   it is closed (1008); 10 000 by default, `0` waits without end.
 * - `WS_IS_AUTH_REQUIRED`: whether a connection that has not authenticated is refused every
 *   message but `auth` and `ping` and gets no sends, broadcasts or room messages; on by default.
 *   A server with no `@OnAuthenticate` handler has nothing to authenticate with: while neither
 *   this key, `WS_AUTH_TIMEOUT_MS` nor the setup states it, such a server is public (no
 *   requirement, no deadline); a stated one without a handler stops the start
 *   (`leyyo.websocket.no-authenticate`).
 * - `WS_AUTH_CLOSE_CODE`: the close code of a connection closed for its credentials (the auth
 *   deadline, the expiry of its token, and a call of `@leyyo/websocket-live` before it
 *   authenticated); 1008 (policy violation) by default, or a code of the application's range
 *   (3000-4999) such as 4401, so its clients tell a token problem from any other close. Socket.IO
 *   carries no close codes: its clients only see that the connection closed.
 * - `WS_SHOULD_CLOSE_UNSECURED_HANDLERS`: whether an `@OnMessage` handler with neither security nor
 *   `@Public` is closed in production and staging (`DEPLOY_ENV`, else `NODE_ENV`; its messages
 *   are answered with a developer error), on by default; `false` keeps it open there too, with the
 *   warning only (`leyyo.websocket.handler.unsecured`), as in every other environment.
 */
@Config(FQN.of('WsConfig'), {
  prefix: 'WS',
  validate: (values) =>
    typeof values['authTimeoutMs'] === 'number' &&
    values['authTimeoutMs'] >= 0 &&
    closeCodeCheck.isAuthCode(values['authCloseCode']),
})
export class WsConfig {
  @Field('leyyo.core.Integer')
  authTimeoutMs = 10_000;
  @Field('boolean')
  isAuthRequired = true;
  @Field('leyyo.core.Integer')
  authCloseCode = 1008;
  @Field('boolean')
  shouldCloseUnsecuredHandlers = true;
}
