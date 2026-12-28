// The guard first, as in the main entry point: a second copy fails before any of its code runs.
import '../leyyo/guard.ts';

// Sending the notifications of @leyyo/entity (an optional peer) to the recipient's sockets.
export {
  WsNotificationChannel,
  type WsNotificationChannelOptions,
  type WsNotificationMessage,
} from './ws-notification-channel.ts';
