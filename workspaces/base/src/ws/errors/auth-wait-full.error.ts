import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * A message that came while the connection's `auth` was still being verified, beyond what one
 * connection may have waiting for it: `maxAuthWaitMessages` messages (`bound` is `messages`) or
 * `maxAuthWaitBytes` bytes of their data (`bound` is `bytes`). The message is not kept; the client
 * sends it again after the answer of its `auth`.
 */
@ErrorDef(FQN, {
  message: 'Too much is waiting for the authentication of the connection ({{bound}})',
})
export class AuthWaitFullError extends TooManyRequestsError {}
