import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** A `subscribe` to a topic the service does not send live (not declared on `wsLive`). */
@ErrorDef({
  message: 'No live topic {{topic}}',
  fqn: FQN.of('LiveTopicNotFoundError'),
})
export class LiveTopicNotFoundError extends NotFoundError {}
