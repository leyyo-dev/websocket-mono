/** A message type: dotted kebab-case, `orders.create`. */
export const MESSAGE_TYPE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)*$/;

/**
 * The message types of the server itself, never of a handler: `error` (the error of a message
 * without an answer), `ping` and `pong` (a client's own liveness check, answered by the server),
 * `auth` (new credentials for the open connection).
 */
export const RESERVED_TYPES: readonly string[] = ['error', 'ping', 'pong', 'auth'];
