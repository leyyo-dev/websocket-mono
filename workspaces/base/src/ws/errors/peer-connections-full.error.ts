import { ErrorDef, TooManyRequestsError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * The address has as many connections open on this pod as `maxConnectionsPerPeer` allows; the
 * upgrade is refused (429).
 */
@ErrorDef({
  message: 'Too many connections are open from this address',
  fqn: FQN.of('PeerConnectionsFullError'),
})
export class PeerConnectionsFullError extends TooManyRequestsError {}
