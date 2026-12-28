import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** An `http` message of `GET`, `HEAD` or `OPTIONS` with a `body`: those carry none here. */
@ErrorDef(FQN, { message: 'A {{method}} call carries no body', group: 'validation' })
export class LiveBodyNotAllowedError extends BadRequestError {}
