import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/** A `subscribe` to a topic the service does not send live (not declared on `wsLive`). */
@ErrorDef(FQN, { message: 'No live topic {{topic}}' })
export class LiveTopicNotFoundError extends NotFoundError {}
