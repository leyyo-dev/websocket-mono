import { ErrorDef, RequestHeaderFieldsTooLargeError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * An `http` message with more headers than `WS_LIVE_CALL_MAX_HEADERS`, or more bytes of them than
 * `WS_LIVE_CALL_MAX_HEADER_BYTES`.
 */
@ErrorDef(FQN, {
  message:
    'A call through the socket sets {{headers}} headers of {{bytes}} bytes; at most {{maxHeaders}} of {{maxBytes}} bytes',
  group: 'validation',
})
export class LiveHeadersTooLargeError extends RequestHeaderFieldsTooLargeError {}
