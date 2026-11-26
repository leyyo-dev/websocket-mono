import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * An `http` message with a header it may not set: one `WS_LIVE_CALL_HEADERS` does not list, or one
 * of who the caller is or where the call comes from, which come from the connection.
 */
@ErrorDef({
  message: 'A call through the socket may not set the header {{header}}',
  group: 'validation',
  fqn: FQN.of('LiveHeaderNotAllowedError'),
})
export class LiveHeaderNotAllowedError extends BadRequestError {}
