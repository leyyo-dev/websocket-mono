import { describe, expectTypeOf, test } from 'vitest';
import type {
  WsContract,
  WsContractSocket,
  WsDownFrame,
  WsErrorFrame,
  WsInput,
  WsMessages,
  WsMessageType,
  WsOutput,
  WsSent,
  WsSentType,
  WsUpFrame,
} from '@leyyo/websocket-types';

// The types package of an example service, as it writes them.
interface CreateOrder {
  title: string;
}
interface Order {
  id: string;
  title: string;
}
interface OrderChanged {
  id: string;
  revision: number;
}
// leyyo-define:literal
const ITEMS = ['orders.create', 'orders.list', 'orders.cancel'] as const;
type OrderSocketType = (typeof ITEMS)[number];
type OrderSocketMessages = WsMessages<
  OrderSocketType,
  {
    'orders.create': { input: CreateOrder; output: Order };
    'orders.list': { input: undefined; output: Order[] };
    'orders.cancel': { input: { id: string } | undefined; output: boolean };
  }
>;
interface OrderSocketSends {
  'orders.changed': OrderChanged;
}
type OrderSocketContract = WsContract<OrderSocketMessages, OrderSocketSends>;

describe('a message contract', () => {
  test('[websocket-t153] the list of types and the map of messages match; the helpers read the contract', () => {
    type Missing = WsMessages<
      'a.one' | 'a.two',
      // @ts-expect-error a type of the list without a spec
      { 'a.one': { input: undefined; output: undefined } }
    >;
    type Extra = WsMessages<
      'a.one',
      // @ts-expect-error a spec of a type that is not in the list
      {
        'a.one': { input: undefined; output: undefined };
        'a.two': { input: undefined; output: undefined };
      }
    >;
    expectTypeOf<Missing | Extra>().not.toBeNever();
    expectTypeOf<WsMessageType<OrderSocketContract>>().toEqualTypeOf<OrderSocketType>();
    expectTypeOf(ITEMS).items.toEqualTypeOf<OrderSocketType>();
    expectTypeOf<WsInput<OrderSocketContract, 'orders.create'>>().toEqualTypeOf<CreateOrder>();
    expectTypeOf<WsOutput<OrderSocketContract, 'orders.list'>>().toEqualTypeOf<Order[]>();
    expectTypeOf<WsSentType<OrderSocketContract>>().toEqualTypeOf<'orders.changed'>();
    expectTypeOf<WsSent<OrderSocketContract, 'orders.changed'>>().toEqualTypeOf<OrderChanged>();
    expectTypeOf<WsUpFrame<OrderSocketContract>>().toExtend<{
      type: OrderSocketType;
      id?: string;
      data: unknown;
    }>();
    expectTypeOf<WsErrorFrame>().toExtend<WsDownFrame<OrderSocketContract>>();
    expectTypeOf<{ type: 'orders.changed'; data: OrderChanged }>().toExtend<
      WsDownFrame<OrderSocketContract>
    >();
    expectTypeOf<{ type: 'orders.changed'; data: Order }>().not.toExtend<
      WsDownFrame<OrderSocketContract>
    >();
  });

  test('[websocket-t154] a socket typed by the contract checks the type, the data and the answer', () => {
    const typecheckOnly = (socket: WsContractSocket<OrderSocketContract>): void => {
      expectTypeOf(socket.send('orders.create', { title: 'Pens' })).toEqualTypeOf<Promise<Order>>();
      expectTypeOf(socket.send('orders.list')).toEqualTypeOf<Promise<Order[]>>();
      expectTypeOf(socket.send('orders.cancel')).toEqualTypeOf<Promise<boolean>>();
      // @ts-expect-error the data of another message
      void socket.send('orders.create', { id: '1' });
      // @ts-expect-error a message with data needs it
      void socket.send('orders.create');
      // @ts-expect-error a type the contract does not have
      void socket.send('orders.delete', {});
      socket.on('orders.changed', (data) => {
        expectTypeOf(data).toEqualTypeOf<OrderChanged>();
      });
      // @ts-expect-error a type the server does not send unasked
      socket.on('orders.create', () => undefined);
    };
    expectTypeOf(typecheckOnly).toBeFunction();
  });
});
