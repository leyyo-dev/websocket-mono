// leyyo-define:literal
const ITEMS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
/**
 * The method of an `http` message, as HTTP names it (upper case, the standard's form). `GET`,
 * `HEAD` and `OPTIONS` carry no body.
 * @see RFC 9110 9
 */
export type LiveHttpMethod = (typeof ITEMS)[number];
/** Every method an `http` message may have. */
export const LiveHttpMethodItems: readonly [LiveHttpMethod, ...LiveHttpMethod[]] = ITEMS;
