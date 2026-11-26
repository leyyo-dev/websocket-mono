import { afterEach, describe, expectTypeOf, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { Input, NoInput, Output, provider } from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import {
  messageContract,
  OnMessage,
  WsApi,
  WsController,
  wsServer,
  type WsAnswer,
  type WsApiOptions,
} from '@leyyo/websocket';
import type { WsContract, WsMessages } from '@leyyo/websocket-types';
import { FakeWsProvider } from './fake.ts';

// The types package of the service.
// leyyo-define:literal
const ITEMS = ['orders.create', 'orders.count'] as const;
type OrderSocketType = (typeof ITEMS)[number];
const OrderSocketTypeItems: readonly [OrderSocketType, ...OrderSocketType[]] = ITEMS;
type OrderSocketContract = WsContract<
  WsMessages<
    OrderSocketType,
    {
      'orders.create': { input: string; output: string };
      'orders.count': { input: undefined; output: number };
    }
  >,
  { 'orders.changed': string }
>;

@WsApi<OrderSocketContract>({ types: OrderSocketTypeItems, sends: { 'orders.changed': 'string' } })
class OrderSocketApi {
  @OnMessage('orders.create')
  @Input('string')
  @Output('string')
  create(input: string): Promise<string> {
    return messageContract(input);
  }

  @OnMessage('orders.count')
  @NoInput()
  @Output('number')
  count(): number {
    return messageContract();
  }
}

@WsController()
class OrderSocket extends OrderSocketApi {
  override create(input: string): Promise<string> {
    return Promise.resolve(`created ${input}`);
  }

  override count(): number {
    return 2;
  }
}

/** Sends one message through a connection and gives its answer. */
async function ask(type: string, data: unknown): Promise<WsAnswer> {
  const session = wsServer.open(
    { send: () => undefined, close: () => undefined },
    { path: '/ws', query: {}, headers: {} },
  );
  return new Promise<WsAnswer>((resolve) => {
    session.receive({ type, data, answer: resolve });
  });
}

describe('a message contract', () => {
  afterEach(async () => {
    await wsServer.close();
    wsServer.$testReset();
    provider.$testClear('ws');
    provider.$testClear('http-server');
  });

  const attach = (): void => {
    MemoryHttpProvider.create().attach();
    FakeWsProvider.create().attach();
  };

  test('[websocket-t155] a controller that extends its contract takes its types with its own methods', async () => {
    attach();
    wsServer.mount({ controllers: [OrderSocket] });
    testMatch.same([...wsServer.types].sort(), ['orders.count', 'orders.create']);
    testMatch.same(await ask('orders.create', 'pens'), { data: 'created pens' });
    testMatch.same(await ask('orders.count', undefined), { data: 2 });
  });

  test('[websocket-t156] the start fails when the controller does not override a method of its contract', () => {
    attach();
    @WsController()
    class HalfSocket extends OrderSocketApi {
      override create(input: string): Promise<string> {
        return Promise.resolve(input);
      }
    }
    assert.throws(
      () => wsServer.mount({ controllers: [HalfSocket] }),
      testMatch.error({ code: 'leyyo.websocket.contract-method' }),
    );
    @WsController()
    @WsApi()
    class SelfSocket {
      @OnMessage('orders.self')
      @Output('string')
      self(): string {
        return messageContract();
      }
    }
    assert.throws(
      () => wsServer.mount({ controllers: [SelfSocket] }),
      testMatch.error({ code: 'leyyo.websocket.contract-method' }),
    );
  });

  test('[websocket-t157] the start fails when an override takes another type, input or output', () => {
    attach();
    @WsController()
    class RenamedSocket extends OrderSocket {
      @OnMessage('orders.make')
      override create(input: string): Promise<string> {
        return Promise.resolve(input);
      }
    }
    assert.throws(
      () => wsServer.mount({ controllers: [RenamedSocket] }),
      testMatch.error({ code: 'leyyo.websocket.contract-type' }),
    );
    @WsController()
    class RetypedSocket extends OrderSocket {
      @Output('string')
      override count(): number {
        return 3;
      }
    }
    assert.throws(
      () => wsServer.mount({ controllers: [RetypedSocket] }),
      testMatch.error({ code: 'leyyo.websocket.contract-io' }),
    );
    // The same types written again on the override are the contract's.
    @WsController()
    class RepeatedSocket extends OrderSocket {
      @OnMessage('orders.count')
      @NoInput()
      @Output('number')
      override count(): number {
        return 4;
      }
    }
    assert.ok(wsServer.mount({ controllers: [RepeatedSocket] }) !== undefined);
  });

  test('[websocket-t158] the types of the types package are the methods of the contract; types and sends are message types', () => {
    attach();
    @WsApi({ types: ['orders.create', 'orders.drop'] })
    class ListedApi {
      @OnMessage('orders.create')
      @Output('string')
      create(): string {
        return messageContract();
      }

      @OnMessage('orders.more')
      @Output('string')
      more(): string {
        return messageContract();
      }
    }
    @WsController()
    class ListedSocket extends ListedApi {
      override create(): string {
        return 'created';
      }

      override more(): string {
        return 'more';
      }
    }
    assert.throws(
      () => wsServer.mount({ controllers: [ListedSocket] }),
      testMatch.error({
        code: 'leyyo.websocket.contract-types',
        params: { missing: ['orders.drop'], extra: ['orders.more'] },
      }),
    );
    for (const options of [
      { types: ['orders.create', 'orders.create'] },
      { types: ['auth'] },
      { sends: { Orders_changed: 'string' } },
      { sends: { error: 'string' } },
    ]) {
      assert.throws(
        () => {
          @WsApi(options)
          class BadApi {}
          return BadApi;
        },
        testMatch.error({ code: 'leyyo.websocket.invalid-type' }),
      );
    }
    assert.throws(
      () => messageContract('x'),
      testMatch.error({ code: 'leyyo.websocket.not-implemented' }),
    );
  });

  test('[websocket-t159] the options of @WsApi are checked against the contract of the types package', () => {
    type Options = WsApiOptions<OrderSocketContract>;
    // @ts-expect-error the contract sends orders.changed: sends names it
    const noSends: Options = { types: ['orders.create'] };
    // @ts-expect-error a type the contract does not have
    const otherType: Options = { types: ['orders.drop'], sends: { 'orders.changed': 'string' } };
    const otherSend: Options = {
      // @ts-expect-error a send the contract does not have
      sends: { 'orders.changed': 'string', 'orders.dropped': 'string' },
    };
    expectTypeOf([noSends, otherType, otherSend]).toBeArray();
    // Without a contract, any types and sends, or none.
    expectTypeOf<{ sends: { 'a.b': 'string' } }>().toExtend<WsApiOptions>();
    expectTypeOf<object>().toExtend<WsApiOptions>();
    expectTypeOf<object>().not.toExtend<Options>();
  });
});
