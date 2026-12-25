import { Fqn, Output } from '@leyyo/core';
import { OnMessage, WsController } from '@leyyo/websocket';

// Stands in for a package of Leyyo with a controller of its own (see its package.json).
@WsController()
@Fqn('leyyo.probe.ProbeSocket')
export class ProbeSocket {
  @OnMessage('probe.check')
  @Output('string')
  check(): string {
    return 'ok';
  }
}
