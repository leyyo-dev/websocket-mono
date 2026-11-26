/**
 * One message type a service takes: the data of the message (`input`) and the data of its answer
 * (`output`). `undefined` for a message that carries no data, or an answer without data.
 */
export interface WsMessageSpec<I = unknown, O = unknown> {
  input: I;
  output: O;
}

/** A map from message types to their specs, of any keys. */
export type WsMessageMap<M> = { readonly [K in keyof M]: WsMessageSpec };

/**
 * The messages of a contract, checked against the literal of its types (`T`): each type of `T`
 * has its spec, and the map has no other key, so the list and the map never drift apart.
 *
 * ```ts
 * export type OrderSocketMessages = WsMessages<OrderSocketType, {
 *   'orders.create': { input: CreateOrder; output: Order };
 *   'orders.cancel': { input: OrderId; output: undefined };
 * }>;
 * ```
 */
export type WsMessages<
  T extends string,
  M extends Readonly<Record<T, WsMessageSpec>> & Readonly<Record<Exclude<keyof M, T>, never>>,
> = M;

/**
 * The messages a service's WebSocket server takes (`messages`: type to input and output) and the
 * messages it sends unasked (`sends`: type to data). Types only: it lives in the service's types
 * package, and a front end types its socket with it (`WsContractSocket`).
 *
 * ```ts
 * export type OrderSocketContract = WsContract<OrderSocketMessages, OrderSocketSends>;
 * ```
 */
export interface WsContract<
  M extends WsMessageMap<M> = Record<string, WsMessageSpec>,
  S extends object = Record<string, unknown>,
> {
  readonly messages: M;
  readonly sends: S;
}

/** The message types of a contract: `'orders.create' | 'orders.cancel'`. */
export type WsMessageType<C extends WsContract<object, object>> = keyof C['messages'] & string;

/** The data of a message of the contract. */
export type WsInput<
  C extends WsContract<object, object>,
  T extends WsMessageType<C>,
> = C['messages'][T] extends { input: infer I } ? I : never;

/** The data of the answer to a message of the contract. */
export type WsOutput<
  C extends WsContract<object, object>,
  T extends WsMessageType<C>,
> = C['messages'][T] extends { output: infer O } ? O : never;

/** The types the server of the contract sends unasked: `'orders.changed'`. */
export type WsSentType<C extends WsContract<object, object>> = keyof C['sends'] & string;

/** The data of a message the server of the contract sends unasked. */
export type WsSent<C extends WsContract<object, object>, T extends WsSentType<C>> = C['sends'][T];

/** The data argument of `send`: may be left out when the message's data may be `undefined`. */
export type WsInputArgs<C extends WsContract<object, object>, T extends WsMessageType<C>> =
  undefined extends WsInput<C, T> ? [input?: WsInput<C, T>] : [input: WsInput<C, T>];

/**
 * A client socket typed by a contract: what a front end implements on its own WebSocket (or
 * Socket.IO) client, so every call is checked against the service's types.
 *
 * ```ts
 * const order = await socket.send('orders.create', { title: 'Pens' }); // Order
 * const stop = socket.on('orders.changed', (data) => reload(data.id));
 * ```
 */
export interface WsContractSocket<C extends WsContract<object, object>> {
  /**
   * Sends a message with an `id` and settles with the data of its answer (`replyTo`); rejects
   * with the `error` frame's data when the server answers with an error.
   */
  send<T extends WsMessageType<C>>(type: T, ...input: WsInputArgs<C, T>): Promise<WsOutput<C, T>>;
  /** Listens to a message the server sends unasked; the returned function stops listening. */
  on<T extends WsSentType<C>>(type: T, listener: (data: WsSent<C, T>) => void): () => void;
}

/**
 * A message a client sends: its type, its data and, when it waits for an answer, an `id` the
 * answer carries back as `replyTo`.
 */
export interface WsRequestFrame<T extends string = string, D = unknown> {
  type: T;
  id?: string;
  data: D;
}

/**
 * The answer to a message with an `id`; `language` names the locale of the texts it carries, when
 * it carries any.
 */
export interface WsReplyFrame<T extends string = string, D = unknown> {
  type: T;
  replyTo: string;
  data: D;
  language?: string;
}

/** One error of an `error` frame: the FQN of its class, its message and its params. */
export interface WsErrorItem {
  name: string;
  message: string;
  /** Its params; the error's own `$` params never travel. */
  params?: Record<string, unknown>;
}

/**
 * What an `error` frame carries: the error answer of `@leyyo/core` (`ErrorResponse`), the same
 * body as over HTTP. Errors are told apart by `name` only.
 */
export interface WsErrorData extends WsErrorItem {
  /** The errors of a refusal of several (a `ValidationError`'s fields), one level. */
  items?: WsErrorItem[];
  /** The status the answer would have over HTTP (400-599); missing from an older server. */
  status?: number;
  /** When the answer was made, UTC epoch milliseconds. */
  time?: number;
  /** The correlation id of the call. */
  correlation?: string;
  /** The services the error went through, when the server shows them. */
  services?: string[];
}

/**
 * The answer to a message that failed (with `replyTo` when the message had an `id`), or to a frame
 * the server could not read. Errors are told apart by `name` only.
 */
export interface WsErrorFrame {
  type: 'error';
  replyTo?: string;
  data: WsErrorData;
  language?: string;
}

/** A message the server sends unasked; `position` only on the events of Live. */
export interface WsSentFrame<T extends string = string, D = unknown> {
  type: T;
  data: D;
  position?: string;
}

/** Every message a client of the contract may send. */
export type WsUpFrame<C extends WsContract<object, object>> = {
  [T in WsMessageType<C>]: WsRequestFrame<T, WsInput<C, T>>;
}[WsMessageType<C>];

/**
 * Every frame a client of the contract may get: the answers, the errors and the messages sent
 * unasked. `replyTo` tells an answer from a message sent unasked.
 */
export type WsDownFrame<C extends WsContract<object, object>> =
  | { [T in WsMessageType<C>]: WsReplyFrame<T, WsOutput<C, T>> }[WsMessageType<C>]
  | WsErrorFrame
  | { [T in WsSentType<C>]: WsSentFrame<T, WsSent<C, T>> }[WsSentType<C>];
