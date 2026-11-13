import { BadRequestError, ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../fqn.ts';

/** No handler takes the message's type. */
@ErrorDef({
  message: 'No handler for the message {{type}}',
  fqn: FQN.of('MessageNotFoundError'),
})
export class MessageNotFoundError extends NotFoundError {}

/** An `auth` message carries something else than the credential headers of the connection. */
@ErrorDef({
  message: 'The credentials cannot be taken',
  group: 'validation',
  fqn: FQN.of('InvalidCredentialsMessageError'),
})
export class InvalidCredentialsMessageError extends BadRequestError {}

/** A frame that is not a message: not JSON, or without a `type`. */
@ErrorDef({
  message: 'The message cannot be read',
  group: 'validation',
  fqn: FQN.of('InvalidMessageError'),
})
export class InvalidMessageError extends BadRequestError {}
