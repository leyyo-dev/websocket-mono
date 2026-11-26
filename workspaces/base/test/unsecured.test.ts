import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  config,
  ConflictError,
  defineCheck,
  developerTodos,
  developerWarnings,
  HIDDEN_ERROR_NAME,
  Output,
  provider,
  registry,
  setFqn,
} from '@leyyo/core';
import { MemoryHttpProvider } from '@leyyo/server';
import { OnMessage, WsController, wsServer, type WsAnswer, type WsSession } from '@leyyo/websocket';
import { FakeWsProvider } from './fake.ts';

/** A security middleware as `@leyyo/security` tags its own: `security`. */
const securedDef = defineCheck({
  fqn: 'unsecured_test.Secured',
  contexts: ['ws'],
  tags: ['security'],
  failure: ConflictError,
  defaultCallback: () => true,
});
const Secured = securedDef.factory(() => securedDef.decorate(undefined));

/** A decorator tagged `opens-security`, as `@Public` of `@leyyo/security` is. */
const openDef = registry.define({
  fqn: 'unsecured_test.Open',
  targets: ['class', 'method'],
  tags: ['security', 'opens-security'],
});
const Open = openDef.factory(() => openDef.decorate());

@WsController()
class ShopSocket {
  @OnMessage('shop.open')
  @Output('string')
  open(): string {
    return 'open';
  }

  @OnMessage('shop.secured')
  @Secured()
  @Output('string')
  secured(): string {
    return 'secured';
  }
}

@WsController()
@Open()
class StockSocket {
  @OnMessage('stock.list')
  @Output('string')
  list(): string {
    return 'stock';
  }
}

@WsController()
class ProbeSocket {
  @OnMessage('probe.check')
  @Output('string')
  check(): string {
    return 'ok';
  }
}
setFqn(ProbeSocket, 'leyyo.probe.ProbeSocket');

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  config.$testReset();
});

/** The frames the server sent a connection on its own (`error` among them). */
const frames: { type: string; data: unknown }[] = [];

/** Mounts the controllers under `env` and opens a connection. */
async function serve(env: Record<string, string>): Promise<WsSession> {
  await wsServer.close();
  wsServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  config.$testReset();
  config.load({ sources: [testTool.source(env)] });
  frames.length = 0;
  MemoryHttpProvider.create().attach();
  FakeWsProvider.create().attach();
  wsServer.mount({ controllers: [ShopSocket, StockSocket, ProbeSocket] });
  return wsServer.open(
    {
      send: (type, data) => {
        frames.push({ type, data });
      },
      close: () => undefined,
    },
    { path: '/ws', query: {}, headers: {} },
  );
}

/** The answer of a message that asks for one. */
function ask(session: WsSession, type: string): Promise<WsAnswer> {
  return new Promise((resolve) => {
    session.receive({ type, data: undefined, answer: resolve });
  });
}

/** The targets of the `leyyo.websocket.handler.unsecured` warnings from now on. */
function warned(): { (): unknown[]; clear(): void } {
  const spy = vi.spyOn(developerWarnings, 'warn');
  const written = vi.spyOn(developerTodos, 'write').mockImplementation(() => undefined);
  onTestFinished(() => {
    spy.mockRestore();
    written.mockRestore();
  });
  const targets = (): unknown[] =>
    spy.mock.calls
      .filter((c) => c[0] === 'leyyo.websocket.handler.unsecured')
      .map((c) => c[2]?.['target']);
  return Object.assign(targets, {
    clear: () => {
      spy.mockClear();
    },
  });
}

describe('handlers without security', () => {
  test('[websocket-t107] a handler with neither security nor @Public is warned of; in development it runs', async () => {
    const targets = warned();
    for (const env of [{ DEPLOY_ENV: 'development' }, { NODE_ENV: 'test' }]) {
      targets.clear();
      const session = await serve(env);
      testMatch.same(targets(), ['ShopSocket.open']);
      testMatch.same(await ask(session, 'shop.open'), { data: 'open' });
    }
  });

  test('[websocket-t108] in production and staging it is answered with a developer error, an error frame too; security, @Public and a Leyyo controller keep it open', async () => {
    for (const env of [{ DEPLOY_ENV: 'production' }, { NODE_ENV: 'staging' }]) {
      const session = await serve(env);
      const refused = await ask(session, 'shop.open');
      assert.ok('error' in refused);
      testMatch.like(refused.error, { name: HIDDEN_ERROR_NAME });
      // Without an answer asked for, the error comes as an `error` frame.
      session.receive({ type: 'shop.open', data: undefined });
      await vi.waitFor(() => {
        assert.equal(frames.length, 1);
      });
      testMatch.like(frames[0], { type: 'error', data: { name: HIDDEN_ERROR_NAME } });
      testMatch.same(await ask(session, 'shop.secured'), { data: 'secured' });
      testMatch.same(await ask(session, 'stock.list'), { data: 'stock' });
      testMatch.same(await ask(session, 'probe.check'), { data: 'ok' });
    }
  });

  test('[websocket-t109] WS_SHOULD_CLOSE_UNSECURED_HANDLERS=false keeps it open in production, with the warning', async () => {
    const targets = warned();
    const session = await serve({
      DEPLOY_ENV: 'production',
      WS_SHOULD_CLOSE_UNSECURED_HANDLERS: 'false',
    });
    testMatch.same(targets(), ['ShopSocket.open']);
    testMatch.same(await ask(session, 'shop.open'), { data: 'open' });
  });
});
