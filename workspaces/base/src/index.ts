// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads the Symbol.metadata polyfill the decorators below need and the call scope the
// connections run in.
import './leyyo/guard.ts';

// The WebSocket server: the ws area, its providers' base, the handlers, connections and rooms.
export { wsCall, type WsCallFields } from './ws/ws-call.ctx.ts';
export { InvalidCredentialsMessageError } from './ws/errors/invalid-credentials-message.error.ts';
export { InvalidMessageError } from './ws/errors/invalid-message.error.ts';
export { MessageNotFoundError } from './ws/errors/message-not-found.error.ts';
export { AuthWaitFullError } from './ws/errors/auth-wait-full.error.ts';
export { PeerConnectionsFullError } from './ws/errors/peer-connections-full.error.ts';
export { WsServerFullError } from './ws/errors/ws-server-full.error.ts';
export { UnauthenticatedConnectionError } from './ws/errors/unauthenticated-connection.error.ts';
export { WsRelayUnavailableError } from './ws/errors/ws-relay-unavailable.error.ts';
export { WsServerUnavailableError } from './ws/errors/ws-server-unavailable.error.ts';
export { WsConfig } from './config/ws.config.ts';
export {
  WsErrorFilter,
  wsErrorFilters,
  type WsErrorCase,
  type WsErrorFilterFunction,
  type WsErrorFilters,
} from './ws/error-filters.ts';
export { wsMetrics, type WsMessageResult, type WsMetrics } from './ws/metrics.ts';
export {
  handshakeOf,
  WsProvider,
  WsSetup,
  type WsAnswer,
  type WsHandshake,
  type WsInbound,
  type WsMessageRate,
  type WsOptions,
  type WsRelay,
  type WsRelayMessage,
  type WsSendFields,
  type WsSession,
  type WsRefusal,
  type WsSessions,
  type WsSetupOptions,
  type WsSocket,
  type WsRawPath,
  type WsUpgradeRequest,
  type WsUpgradeSource,
} from './ws/provider.ts';
export { messageContract, WsApi, type WsApiOptions, type WsApiSpec } from './ws/ws-api.ts';
export type {
  WsPlug,
  WsPlugCatalog,
  WsPlugConnection,
  WsPlugHost,
  WsPlugMessage,
  WsPlugMessageSpec,
} from './ws/plug.ts';
export {
  OnAuthenticate,
  OnConnect,
  OnDisconnect,
  OnMessage,
  WS_CONNECTION,
  WsController,
  type WsServer,
  WsServerHost,
  wsServer,
  type WsConnection,
  type WsLazyOptions,
} from './ws/server.ts';
