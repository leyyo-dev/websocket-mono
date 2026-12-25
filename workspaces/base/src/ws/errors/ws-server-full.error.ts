import { ErrorDef, ServiceUnavailableError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** This pod has as many connections as `maxConnections` allows; the upgrade is refused (503). */
@ErrorDef({
  message: 'The WebSocket server takes no more connections now',
  fqn: FQN.of('WsServerFullError'),
})
export class WsServerFullError extends ServiceUnavailableError {}
