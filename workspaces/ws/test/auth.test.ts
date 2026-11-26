import { NodeHttpProvider } from '@leyyo/server-node';
import { wsAuthSuite } from '@leyyo/websocket/testing/suite';
import { WsLibProvider } from '@leyyo/websocket-ws';
import { connect } from './client.ts';

wsAuthSuite(
  4,
  (ws) => WsLibProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);
