// The guard first: a second copy fails before any of its code runs.
import './leyyo/guard.ts';

// The ws library serves the message handlers of @leyyo/websocket.
export { WsLibProvider, WsLibSetup, type WsLibOptions, type WsLibSetupOptions } from './ws-lib.ts';

// The ws library, so applications never install their own copy.
export { WebSocket, WebSocketServer } from 'ws';
