import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * The WebSocket server of this pod takes no connections: no `ws` provider is mounted, or the
 * server is closing. Its health check fails with it.
 */
@ErrorDef({
  message: 'The WebSocket server {{server}} takes no connections',
  fqn: FQN.of('WsServerUnavailableError'),
})
export class WsServerUnavailableError extends ServiceUnavailableError {}
