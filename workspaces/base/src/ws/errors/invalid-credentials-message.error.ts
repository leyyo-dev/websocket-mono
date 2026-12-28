import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** An `auth` message carries something else than the credential headers of the connection. */
@ErrorDef(FQN, { message: 'The credentials cannot be taken', group: 'validation' })
export class InvalidCredentialsMessageError extends BadRequestError {}
