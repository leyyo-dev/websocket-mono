import { type AnyClass, builtin, registry, setupError, type TypeInput } from '@leyyo/core';
import type { WsContract, WsMessageType, WsSentType } from '@leyyo/websocket-types';
import { MESSAGE_TYPE, RESERVED_TYPES } from './constants.ts';
import { FQN } from '../leyyo/namespace.ts';

/** A message contract as `@WsApi` keeps it. */
export interface WsApiSpec {
  /**
   * The message types of the contract as its types package lists them (`OrderSocketTypeItems`):
   * the `@OnMessage` types of the class must be exactly these.
   */
  readonly types?: readonly string[];
  /** The types the server sends unasked, with the type of their data (a DTO class, a type name). */
  readonly sends?: Readonly<Record<string, TypeInput>>;
}

/**
 * Options of `@WsApi`, checked against the contract of the types package (`C`, a `WsContract`):
 * `types` holds only its message types, and `sends` has every type it sends unasked, no other.
 */
export type WsApiOptions<C extends WsContract<object, object> = WsContract> = {
  readonly types?: readonly WsMessageType<C>[];
} & (string extends WsSentType<C>
  ? { readonly sends?: Readonly<Record<string, TypeInput>> }
  : [WsSentType<C>] extends [never]
    ? { readonly sends?: undefined }
    : { readonly sends: Readonly<Record<WsSentType<C>, TypeInput>> });

/** The arguments of `@WsApi`: the options may be left out only when the contract sends nothing. */
type WsApiArgs<C extends WsContract<object, object>> =
  object extends WsApiOptions<C> ? [options?: WsApiOptions<C>] : [options: WsApiOptions<C>];

/** Throws when a type of the contract is not a message type a client could get or send. */
function checkTypes(types: readonly string[], field: 'types' | 'sends'): void {
  const wrong = types.filter((t) => !MESSAGE_TYPE.test(t) || RESERVED_TYPES.includes(t));
  const twice = types.filter((t, index) => types.indexOf(t) !== index);
  if (wrong.length > 0 || twice.length > 0) {
    throw setupError(
      'leyyo.websocket.invalid-type',
      `@WsApi takes dotted kebab-case ${field} such as 'orders.create', each once, never ${RESERVED_TYPES.join(', ')}: ${[...wrong, ...twice].join(', ')}`,
      {
        field,
        types: [...wrong, ...twice],
        reserved: RESERVED_TYPES,
        hint: 'A message type is the event name a client sends and answers carry; it is dotted kebab-case, and the server keeps error, ping, pong and auth for itself.',
        fix: "Name every type in dotted kebab-case, once: @WsApi({ types: OrderSocketTypeItems, sends: { 'orders.changed': OrderChangedDto } }).",
      },
    );
  }
}

const apiDef = builtin(FQN.of('WsApi'), () =>
  registry.define<WsApiSpec, 'class'>({
    fqn: FQN.of('WsApi'),
    targets: ['class'],
    contexts: ['ws'],
    tags: ['websocket'],
    validate: (spec) => {
      checkTypes(spec.types ?? [], 'types');
      checkTypes(Object.keys(spec.sends ?? {}), 'sends');
    },
  }),
);

/**
 * The message contract of a service's WebSocket server, shared with its front ends the way
 * `@HttpApi` shares the routes: its methods are `@OnMessage` with `@Input` and `@Output`, its
 * `sends` the messages the server sends unasked. A `@WsController` extends it and overrides every
 * method; the server does not start when one is missing or serves another type, input or output.
 * `C` is the contract of the service's types package, which checks `types` and `sends`.
 * ```ts
 * @WsApi<OrderSocketContract>({ types: OrderSocketTypeItems, sends: { 'orders.changed': OrderChangedDto } })
 * export class OrderSocketApi {
 *   @OnMessage('orders.create') @Input(CreateOrderDto) @Output(OrderDto)
 *   create(input: CreateOrderDto): Promise<OrderDto> { return messageContract(input); }
 * }
 * ```
 */
export const WsApi = apiDef.factory(
  <C extends WsContract<object, object> = WsContract>(...args: WsApiArgs<C>) =>
    apiDef.decorate((args[0] ?? {}) as WsApiSpec),
);

/**
 * The contract of a class, its own `@WsApi` or the one it extends, with the class that carries it;
 * `undefined` for a class without one.
 */
export function wsApiOf(
  cls: AnyClass,
): { readonly contract: AnyClass; readonly spec: WsApiSpec } | undefined {
  const [entry] = registry.decoratorsOf(cls, { def: apiDef });
  if (entry === undefined) {
    return undefined;
  }
  // The class that carries it: the highest one that still sees this very entry.
  let contract = cls;
  for (
    let parent: unknown = Object.getPrototypeOf(cls);
    typeof parent === 'function' &&
    parent !== Function.prototype &&
    registry.decoratorsOf(parent as AnyClass, { def: apiDef }).includes(entry);
    parent = Object.getPrototypeOf(parent)
  ) {
    contract = parent as AnyClass;
  }
  return { contract, spec: entry.options as WsApiSpec };
}

/**
 * The body of a method of a message contract: the controller overrides it, so it never runs. It
 * takes the method's arguments, so they count as used:
 * `create(input: CreateOrderDto): Promise<OrderDto> { return messageContract(input); }`
 * @throws {DeveloperError} `leyyo.websocket.not-implemented` when it runs.
 */
export function messageContract(...input: readonly unknown[]): never {
  throw setupError(
    'leyyo.websocket.not-implemented',
    'A method of a message contract was called; the controller must override it',
    {
      arguments: input.length,
      hint: 'A contract only declares its messages; the @WsController that extends it gives their bodies.',
      fix: 'Override the method in the controller class that extends the contract.',
    },
  );
}
