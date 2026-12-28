import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The relay of the WebSocket server has not started (it is tried again in the background):
 * broadcasts and room messages reach only the connections of this pod. Its health check fails
 * with it.
 */
@ErrorDef(FQN, { message: 'The relay of the WebSocket server {{server}} has not started' })
export class WsRelayUnavailableError extends ServiceUnavailableError {}
