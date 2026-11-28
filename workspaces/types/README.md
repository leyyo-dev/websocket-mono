<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                           ░██                                     ░██                  ░██
                           ░██                                     ░██                  ░██
░██    ░██    ░██ ░███████ ░████████  ░███████  ░███████  ░███████ ░██    ░██░███████░████████
░██    ░██    ░██░██    ░██░██    ░██░██       ░██    ░██░██    ░██░██   ░██░██    ░██  ░██
 ░██  ░████  ░██ ░█████████░██    ░██ ░███████ ░██    ░██░██       ░███████ ░█████████  ░██
  ░██░██ ░██░██  ░██       ░███   ░██       ░██░██    ░██░██    ░██░██   ░██░██         ░██
   ░███   ░███    ░███████ ░██░█████  ░███████  ░███████  ░███████ ░██    ░██░███████    ░████

   ░██
   ░██
░████████░██    ░██░████████  ░███████  ░███████
   ░██   ░██    ░██░██    ░██░██    ░██░██
   ░██   ░██    ░██░██    ░██░█████████ ░███████
   ░██   ░██   ░███░███   ░██░██              ░██
    ░████ ░█████░██░██░█████  ░███████  ░███████
                ░██░██
          ░███████ ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 websocket
🟩 types
🟩 stable

🟦 typescript

🟥 x-js-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/websocket-types

The types of the Leyyo WebSocket server for Node.js and front ends alike: the message contract of a
service (`WsContract`, `WsContractSocket`) and the types of Live (`@leyyo/websocket-live`). Types
and literal lists only, no runtime dependencies.

```bash
npm install @leyyo/websocket-types
```

## Message contract

A service's plain WebSocket messages, as its types package declares them for the front ends
(`@WsApi` of `@leyyo/websocket` is the backend's side): types only, no runtime code.

| Export                                                                         | What                                                                            |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `WsContract<M, S>`                                                             | a contract: `messages` (type to `{ input; output }`) and `sends` (type to data) |
| `WsMessages<T, M>`                                                             | the map of messages, checked against the literal of the types `T`               |
| `WsMessageSpec`, `WsMessageMap`                                                | one message's input and output; a map of them                                   |
| `WsMessageType`, `WsInput`, `WsOutput`, `WsInputArgs`                          | the types of a contract, a message's data and its answer, `send`'s arguments    |
| `WsSentType`, `WsSent`                                                         | the types the server sends unasked, and their data                              |
| `WsContractSocket<C>`                                                          | `send(type, input)` with the answer's type, `on(type, listener)`                |
| `WsRequestFrame`, `WsReplyFrame`, `WsErrorFrame`, `WsErrorData`, `WsSentFrame` | the frames on the wire                                                          |
| `WsUpFrame<C>`, `WsDownFrame<C>`                                               | every frame a client of the contract sends, every frame it gets                 |

A message without data, or an answer without data, is `undefined`; `send` then takes no input.

The service's types package (`@acme/orders-types`) holds the literal of the types and the two
maps, types only:

```ts
// order-socket-type.ts
// leyyo-define:literal
const ITEMS = ['orders.create', 'orders.count'] as const;
export type OrderSocketType = (typeof ITEMS)[number];
export const OrderSocketTypeItems: readonly [OrderSocketType, ...OrderSocketType[]] = ITEMS;

// order-socket.ts
import type { WsContract, WsMessages } from '@leyyo/websocket-types';

export type OrderSocketMessages = WsMessages<
  OrderSocketType,
  {
    'orders.create': { input: CreateOrder; output: Order };
    'orders.count': { input: undefined; output: number };
  }
>;

export interface OrderSocketSends {
  'orders.changed': OrderChanged;
}

export type OrderSocketContract = WsContract<OrderSocketMessages, OrderSocketSends>;
```

`WsMessages` refuses a type of the literal without its spec and a spec of a type the literal does
not list. The backend's contract (`@acme/orders-contracts`, runtime code for backends only) is a
class with `@WsApi`, its DTOs implementing the interfaces of the types package:

```ts
@WsApi<OrderSocketContract>({
  types: OrderSocketTypeItems,
  sends: { 'orders.changed': OrderChangedDto },
})
export class OrderSocketApi {
  @OnMessage('orders.create')
  @Input(CreateOrderDto)
  @Output(OrderDto)
  create(input: CreateOrderDto): Promise<OrderDto> {
    return messageContract(input);
  }

  @OnMessage('orders.count')
  @NoInput()
  @Output('integer')
  count(): Promise<number> {
    return messageContract();
  }
}
```

The service's controller extends it and overrides every method:

```ts
@WsController()
@Authenticate()
export class OrderSocket extends OrderSocketApi {
  private readonly _orders = inject(OrderService);

  override create(input: CreateOrderDto): Promise<OrderDto> {
    return this._orders.create(input);
  }

  override count(): Promise<number> {
    return this._orders.count();
  }
}

await wsServer.toRoom('orders', 'orders.changed', { id: order.id, revision: order.revision });
```

A front end loads only `@acme/orders-types` and `@leyyo/websocket-types` and implements
`WsContractSocket` on its own client once (a sketch on the browser's `WebSocket`):

```ts
import type { OrderSocketContract } from '@acme/orders-types';
import type {
  WsContractSocket,
  WsDownFrame,
  WsErrorData,
  WsInputArgs,
  WsMessageType,
  WsOutput,
  WsSent,
  WsSentType,
} from '@leyyo/websocket-types';

class OrderSocketClient implements WsContractSocket<OrderSocketContract> {
  private _next = 0;
  private readonly _waiting = new Map<string, (frame: WsDownFrame<OrderSocketContract>) => void>();
  private readonly _listeners = new Map<string, Set<(data: unknown) => void>>();

  constructor(private readonly _socket: WebSocket) {
    _socket.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data)) as WsDownFrame<OrderSocketContract>;
      if ('replyTo' in frame && frame.replyTo !== undefined) {
        this._waiting.get(frame.replyTo)?.(frame);
      } else {
        this._listeners.get(frame.type)?.forEach((l) => l(frame.data));
      }
    });
  }

  send<T extends WsMessageType<OrderSocketContract>>(
    type: T,
    ...input: WsInputArgs<OrderSocketContract, T>
  ): Promise<WsOutput<OrderSocketContract, T>> {
    const id = String(++this._next);
    return new Promise((resolve, reject) => {
      this._waiting.set(id, (frame) => {
        this._waiting.delete(id);
        if (frame.type === 'error') {
          reject(frame.data as WsErrorData); // told apart by `name`; `status` as over HTTP
        } else {
          resolve(frame.data as WsOutput<OrderSocketContract, T>);
        }
      });
      this._socket.send(JSON.stringify({ type, id, data: input[0] }));
    });
  }

  on<T extends WsSentType<OrderSocketContract>>(
    type: T,
    listener: (data: WsSent<OrderSocketContract, T>) => void,
  ): () => void {
    const listeners = this._listeners.get(type) ?? new Set();
    this._listeners.set(type, listeners);
    const each = (data: unknown): void => listener(data as WsSent<OrderSocketContract, T>);
    listeners.add(each);
    return () => listeners.delete(each);
  }
}

const socket = new OrderSocketClient(new WebSocket('wss://api.acme.test/orders-api/ws'));
const order = await socket.send('orders.create', { title: 'Pens' }); // Order
const count = await socket.send('orders.count'); // number
socket.on('orders.changed', (data) => reload(data.id)); // data: OrderChanged
// socket.send('orders.create', { id: '1' }) and socket.send('orders.drop') fail to compile
```

## Live

| Export                                           | What                                                                               |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| `LiveHttpRequest`, `LiveHttpResponse`            | the data of an `http` message and of its answer                                    |
| `LiveSubscribe`, `LiveUnsubscribe`, `LiveTopics` | the data of `subscribe` and `unsubscribe`, and their answer                        |
| `LiveEvent`, `LiveEventData`                     | an event sent down: its type (the topic), `{ id, revision }` and `position`        |
| `LiveResync`                                     | the data of `resync`: the topic whose missed events are gone                       |
| `LiveMessageType`, `LiveMessageTypeItems`        | the reserved types of Live: `http`, `subscribe`, `unsubscribe`, `resync`           |
| `LiveHttpMethod`, `LiveHttpMethodItems`          | the methods of an `http` message                                                   |
| `LiveRecordEvent`, `LiveRecordEventItems`        | the lifecycle events of a record (`record-created`, ...), the last part of a topic |

```ts
const frame = JSON.parse(text) as { type: string; data: unknown; position?: string };
if (frame.type === 'resync') {
  reload((frame.data as LiveResync).topic);
} else if (frame.position !== undefined) {
  const event = frame as LiveEvent;
  lastPosition[event.type] = event.position; // sent back as `since` after a reconnect
}
```
