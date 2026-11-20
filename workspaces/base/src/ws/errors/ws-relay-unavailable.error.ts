import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * The relay of the WebSocket server has not started (it is tried again in the background):
 * broadcasts and room messages reach only the connections of this pod. Its health check fails
 * with it.
 */
@ErrorDef({
  message: 'The relay of the WebSocket server {{server}} has not started',
  fqn: FQN.of('WsRelayUnavailableError'),
})
export class WsRelayUnavailableError extends ServiceUnavailableError {}
