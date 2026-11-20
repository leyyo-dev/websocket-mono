import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** A frame that is not a message: not JSON, or without a `type`. */
@ErrorDef({
  message: 'The message cannot be read',
  group: 'validation',
  fqn: FQN.of('InvalidMessageError'),
})
export class InvalidMessageError extends BadRequestError {}
