import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** An `http` message of `GET`, `HEAD` or `OPTIONS` with a `body`: those carry none here. */
@ErrorDef({
  message: 'A {{method}} call carries no body',
  group: 'validation',
  fqn: FQN.of('LiveBodyNotAllowedError'),
})
export class LiveBodyNotAllowedError extends BadRequestError {}
