import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** No handler takes the message's type. */
@ErrorDef(FQN, { message: 'No handler for the message {{type}}' })
export class MessageNotFoundError extends NotFoundError {}
