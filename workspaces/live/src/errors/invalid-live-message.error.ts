import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * A message of Live whose data has not its shape: an `http` without an `id`, a method or a path,
 * a `subscribe` without topics; `field` names the first part that is wrong.
 */
@ErrorDef({
  message: 'The live message has no valid {{field}}',
  group: 'validation',
  fqn: FQN.of('InvalidLiveMessageError'),
})
export class InvalidLiveMessageError extends BadRequestError {}
