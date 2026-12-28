import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/**
 * The WebSocket server of this pod takes no connections: no `ws` provider is mounted, or the
 * server is closing. Its health check fails with it.
 */
@ErrorDef(FQN, { message: 'The WebSocket server {{server}} takes no connections' })
export class WsServerUnavailableError extends ServiceUnavailableError {}
