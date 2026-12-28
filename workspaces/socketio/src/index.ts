// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';

// Socket.IO serves the message handlers of @leyyo/websocket.
export {
  SocketIoProvider,
  SocketIoSetup,
  type SocketIoOptions,
  type SocketIoSetupOptions,
} from './socket-io.ts';

// Socket.IO, so applications never install their own copy.
export { Server, type Socket } from 'socket.io';
