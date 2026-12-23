import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * A message that came while the connection's `auth` was still being verified, beyond what one
 * connection may have waiting for it: `maxAuthWaitMessages` messages (`bound` is `messages`) or
 * `maxAuthWaitBytes` bytes of their data (`bound` is `bytes`). The message is not kept; the client
 * sends it again after the answer of its `auth`.
 */
@ErrorDef({
  message: 'Too much is waiting for the authentication of the connection ({{bound}})',
  fqn: FQN.of('AuthWaitFullError'),
})
export class AuthWaitFullError extends TooManyRequestsError {}
