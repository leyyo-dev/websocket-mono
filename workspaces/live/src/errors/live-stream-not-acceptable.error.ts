import { ErrorDef, NotAcceptableError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * An `http` message whose route answers with a stream (server-sent events, NDJSON), or that asks
 * for one (`accept`): an answer through the socket is one message; streams go over HTTP.
 */
@ErrorDef({
  message: 'A call through the socket cannot answer with a stream',
  fqn: FQN.of('LiveStreamNotAcceptableError'),
})
export class LiveStreamNotAcceptableError extends NotAcceptableError {}
