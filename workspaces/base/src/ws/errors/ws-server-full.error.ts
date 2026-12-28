import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** This pod has as many connections as `maxConnections` allows; the upgrade is refused (503). */
@ErrorDef(FQN, { message: 'The WebSocket server takes no more connections now' })
export class WsServerFullError extends ServiceUnavailableError {}
