// leyyo-define:literal
const ITEMS = ['http', 'subscribe', 'unsubscribe', 'resync'] as const;
/**
 * A message type of Live (`@leyyo/websocket-live`), reserved on a server that plugs it in: `http`
 * (a call up), `subscribe` and `unsubscribe` (the events a connection gets), `resync` (sent down
 * when the events a client missed are gone).
 */
export type LiveMessageType = (typeof ITEMS)[number];
/** Every message type of Live. */
export const LiveMessageTypeItems: readonly [LiveMessageType, ...LiveMessageType[]] = ITEMS;
