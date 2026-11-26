import { ErrorDef, UnsupportedMediaTypeError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * An `http` message whose `content-type` is not JSON, such as a multipart form: the body of a call
 * through the socket is plain JSON, and files go over HTTP.
 */
@ErrorDef({
  message: 'A call through the socket carries JSON, not {{mediaType}}',
  group: 'validation',
  fqn: FQN.of('LiveMediaTypeUnsupportedError'),
})
export class LiveMediaTypeUnsupportedError extends UnsupportedMediaTypeError {}
