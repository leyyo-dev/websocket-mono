import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A message of Live whose data has not its shape: an `http` without an `id`, a method or a path,
 * a `subscribe` without topics; `field` names the first part that is wrong.
 */
@ErrorDef(FQN, { message: 'The live message has no valid {{field}}', group: 'validation' })
export class InvalidLiveMessageError extends BadRequestError {}
