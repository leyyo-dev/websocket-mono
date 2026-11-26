import { NodeHttpProvider } from '@leyyo/server-node';
import { wsAuthSuite } from '@leyyo/websocket/testing/suite';
import { SocketIoProvider } from '@leyyo/websocket-socketio';
import { connect } from './client.ts';

wsAuthSuite(
  2,
  (ws) => SocketIoProvider.create().ws(ws).attach(),
  (http) => NodeHttpProvider.create().http(http).attach(),
  connect,
);
