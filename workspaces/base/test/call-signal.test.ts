import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
import { callSignal, logger, NoInput, Output, provider, type HandlerContext } from '@leyyo/core';
import { ClientGoneError, MemoryHttpProvider } from '@leyyo/server';
import {
  OnDisconnect,
  OnMessage,
  WS_CONNECTION,
  WsController,
  wsServer,
  type WsOptions,
  type WsPlug,
} from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** The signal the outgoing calls of each handler take, by its message. */
const signals = new Map<string, AbortSignal | undefined>();
let gate = Promise.withResolvers<undefined>();

@WsController()
class PaymentSocket {
  @OnMessage('payments.capture')
  @NoInput()
  @Output('string')
  async capture(): Promise<string> {
    signals.set('capture', callSignal.signal);
    await gate.promise;
    return 'captured';
  }

  @OnMessage('payments.quick')
  @NoInput()
  @Output('string')
  quick(): string {
    signals.set('quick', callSignal.signal);
    return 'done';
  }

  @OnMessage('payments.leave')
  @NoInput()
  @Output('string')
  async leave(_input: undefined, ctx: HandlerContext): Promise<string> {
    signals.set('leave', callSignal.signal);
    ctx.get(WS_CONNECTION).close(1000, 'bye');
    await gate.promise;
    return 'left';
  }

  @OnDisconnect()
  @NoInput()
  gone(): void {
    signals.set('disconnect', callSignal.signal);
  }
}

/** A plug that keeps the signal of its message and waits. */
const plug: WsPlug = {
  name: 'payments',
  types: ['payments.plug'],
  expiryGraceMs: 0,
  mount: () => undefined,
  receive: async (message) => {
    signals.set('plug', message.signal);
    await gate.promise;
  },
  close: () => Promise.resolve(),
};

/** A mounted server and an open connection; `close` is the client's, or the end of the server's. */
function open(options: WsOptions = {}): {
  readonly send: (type: string) => void;
  readonly close: () => void;
} {
  MemoryHttpProvider.create().attach();
  FakeWsProvider.create()
    .ws({ drainTimeoutMs: 20, ...options })
    .attach();
  wsServer.mount({ controllers: [PaymentSocket] });
  const session = wsServer.open(
    { send: () => undefined, close: () => undefined },
    { path: '/ws', query: {}, headers: {} },
  );
  return {
    send: (type) => {
      session.receive({ type, data: undefined });
    },
    close: () => {
      session.closed(1005, '');
    },
  };
}

/** Waits until the handler of a message has its signal. */
const started = (name: string): Promise<boolean> => testTool.until(() => signals.has(name));

afterEach(async () => {
  gate.resolve(undefined);
  await wsServer.close();
  gate = Promise.withResolvers<undefined>();
  signals.clear();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  logger.$testReset();
});

describe('the call signal of a message handler', () => {
  test('[websocket-t262] the outgoing calls of the running handlers and plugs end when the client goes away', async () => {
    const client = open({ plugs: [plug] });
    client.send('payments.capture');
    client.send('payments.plug');
    await started('capture');
    await started('plug');
    assert.equal(signals.get('capture')?.aborted, false);
    assert.equal(signals.get('plug')?.aborted, false);
    client.close();
    assert.ok(signals.get('capture')?.reason instanceof ClientGoneError);
    assert.ok(signals.get('plug')?.reason instanceof ClientGoneError);
    // The disconnect handler runs because the client left: its own calls go out.
    await started('disconnect');
    assert.equal(signals.get('disconnect')?.aborted, false);
  });

  test('[websocket-t263] a handler that ended is not reached by a client that leaves later', async () => {
    const client = open();
    client.send('payments.quick');
    await started('quick');
    await testTool.settle(5);
    client.close();
    await started('disconnect');
    assert.equal(signals.get('quick')?.aborted, false);
  });

  test('[websocket-t264] a stop of the server cuts no outgoing call, also past its drain time', async () => {
    logger.$testCapture();
    const client = open();
    client.send('payments.capture');
    await started('capture');
    await wsServer.close();
    // The close frame of the stop ends the socket.
    client.close();
    assert.equal(signals.get('capture')?.aborted, false);
  });

  test('[websocket-t265] a connection this side closes leaves the outgoing calls of its handlers alone', async () => {
    const client = open();
    client.send('payments.leave');
    await started('leave');
    client.close();
    assert.equal(signals.get('leave')?.aborted, false);
  });
});
