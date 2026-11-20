import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** An `auth` message carries something else than the credential headers of the connection. */
@ErrorDef({
  message: 'The credentials cannot be taken',
  group: 'validation',
  fqn: FQN.of('InvalidCredentialsMessageError'),
})
export class InvalidCredentialsMessageError extends BadRequestError {}
