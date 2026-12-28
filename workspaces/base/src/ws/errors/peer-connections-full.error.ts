import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The address has as many connections open on this pod as `maxConnectionsPerPeer` allows; the
 * upgrade is refused (429).
 */
@ErrorDef(FQN, { message: 'Too many connections are open from this address' })
export class PeerConnectionsFullError extends TooManyRequestsError {}
