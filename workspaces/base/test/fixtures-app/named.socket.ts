import { Fqn, Output } from '@leyyo/core';
import { OnMessage, WsController } from '@leyyo/websocket';

/** A class of the application under a name of Leyyo. */
@WsController()
@Fqn('leyyo.shop.NamedSocket')
export class NamedSocket {
  @OnMessage('named.open')
  @Output('string')
  open(): string {
    return 'named';
  }
}
