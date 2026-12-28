import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** A frame that is not a message: not JSON, or without a `type`. */
@ErrorDef(FQN, { message: 'The message cannot be read', group: 'validation' })
export class InvalidMessageError extends BadRequestError {}
