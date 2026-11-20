import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** No handler takes the message's type. */
@ErrorDef({
  message: 'No handler for the message {{type}}',
  fqn: FQN.of('MessageNotFoundError'),
})
export class MessageNotFoundError extends NotFoundError {}
