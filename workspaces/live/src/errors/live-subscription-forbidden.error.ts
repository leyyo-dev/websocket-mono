import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A `subscribe` of a caller that may not read the topic's records (the permission declared for the
 * topic), or whose isolation (tenant) is not known.
 */
@ErrorDef(FQN, { message: 'The caller may not get the events of {{topic}}', group: 'security' })
export class LiveSubscriptionForbiddenError extends ForbiddenError {}
