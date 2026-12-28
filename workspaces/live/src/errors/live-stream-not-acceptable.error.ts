import { ErrorDef, NotAcceptableError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * An `http` message whose route answers with a stream (server-sent events, NDJSON), or that asks
 * for one (`accept`): an answer through the socket is one message; streams go over HTTP.
 */
@ErrorDef(FQN, { message: 'A call through the socket cannot answer with a stream' })
export class LiveStreamNotAcceptableError extends NotAcceptableError {}
