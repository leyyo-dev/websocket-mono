// A hub attached after the server listens, over a real socket of the library, with controllers
// whose classes load on their first message (common-2069; leyyo/common-mono `docs/hooks.md`,
// section 9).
import { afterEach, describe, test } from 'vitest';
import {
  callEndpointTool,
  catalog,
  defineUnit,
  Fqn,
  hub,
  Input,
  Lazy,
  lazyRecords,
  logger,
  Output,
  provider,
  type CallEndpoint,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { MemoryHub } from '@leyyo/common-testing';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { OnMessage, WsController, wsServer } from '@leyyo/websocket';
import { WsLibProvider } from '@leyyo/websocket-ws';
import { connect } from './client.ts';

/** The classes that were loaded, in order. */
const loads: string[] = [];

@WsController()
class EagerSocket {
  @OnMessage('late.eager')
  @Input('string')
  @Output('string')
  read(data: string): string {
    return `eager ${data}`;
  }
}

/** Declares a controller loaded through the entry of its unit (`wsServer.lazy`). */
function lazyByEntry(fqn: string, type: string): void {
  defineUnit(`${fqn}Unit`, {
    entries: {
      [fqn]: () => {
        loads.push(type);
        @Fqn(fqn)
        @WsController()
        class EntrySocket {
          @OnMessage(type)
          @Input('string')
          @Output('string')
          read(data: string): string {
            return `entry ${data}`;
          }
        }
        return Promise.resolve(EntrySocket);
      },
    },
  });
  wsServer.lazy(fqn, { types: [type] });
}

/** Registers the record of a `@Lazy()` controller, as `src/leyyo/gen/lazy.ts` does. */
function lazyByRecord(fqn: string, type: string): void {
  const data = { options: {}, methods: [{ member: 'read', args: [type] }] };
  lazyRecords.register({
    fqn,
    kind: 'ws-controller',
    file: 'src/recorded.socket.ts',
    data,
    hash: lazyRecords.hashOf('ws-controller', data),
    load: () => {
      loads.push(type);
      @Lazy()
      @Fqn(fqn)
      @WsController()
      class RecordedSocket {
        @OnMessage(type)
        @Input('string')
        @Output('string')
        read(data: string): string {
          return `recorded ${data}`;
        }
      }
      return Promise.resolve(RecordedSocket);
    },
  });
}

afterEach(async () => {
  await wsServer.close();
  wsServer.$testReset();
  await httpServer.close();
  httpServer.$testReset();
  provider.$testClear('ws');
  provider.$testClear('http-server');
  callEndpointTool.$testReset();
  await hub.stop();
  hub.$testReset();
  catalog.$testReset();
  logger.$testReset();
});

describe('a hub attached after the start', () => {
  test('[websocket-t240] it learns the path and every type once, those of the lazy controllers too: one loaded before it, and those loaded after it', async () => {
    const lines = logger.$testCapture();
    lazyByEntry('test.late.EarlySocket', 'late.early');
    lazyByEntry('test.late.EntrySocket', 'late.entry');
    lazyByRecord('test.late.RecordedSocket', 'late.recorded');
    const http = NodeHttpProvider.create().http({ port: 0, host: '127.0.0.1' }).attach();
    WsLibProvider.create().ws({}).attach();
    httpServer.mount({ controllers: [] });
    wsServer.mount({ controllers: [EagerSocket] });
    const address = await http.listen();
    await hub.start();
    const url = `ws://127.0.0.1:${String(address.port)}/ws`;
    const first = await connect(url, {});
    testMatch.same(await first.request('late.early', 'a'), { data: 'entry a' });
    testMatch.same(loads, ['late.early']);
    testMatch.same(callEndpointTool.declared, []);

    const central = MemoryHub.create();
    hub.use(central.transport());
    /** What the hub was told on a channel: the type of each endpoint, `path` for the path. */
    const told = (kind: 'declared' | 'observed'): string[] =>
      central.sent
        .filter((s) => s.channel === `websocket.endpoint-${kind}`)
        .map((s) => {
          const { role, tech, target, method } = s.data as CallEndpoint;
          return [role, tech, target, method ?? 'path'].join(' ');
        })
        .sort();
    const named = (...types: string[]): string[] => types.map((t) => `server ws /ws ${t}`).sort();
    const all = named('path', 'late.eager', 'late.early', 'late.entry', 'late.recorded');
    testMatch.same(told('declared'), all);
    // Reading the types again loads no class.
    testMatch.same(loads, ['late.early']);
    testMatch.same(told('observed'), []);

    // Loaded after the hub came, on a connection opened before it.
    testMatch.same(await first.request('late.entry', 'b'), { data: 'entry b' });
    testMatch.same(await first.request('late.recorded', 'c'), { data: 'recorded c' });
    testMatch.same(await first.request('late.early', 'd'), { data: 'entry d' });
    testMatch.same(await first.request('late.recorded', 'e'), { data: 'recorded e' });
    testMatch.same(loads, ['late.early', 'late.entry', 'late.recorded']);
    testMatch.same(told('observed'), named('late.early', 'late.entry', 'late.recorded'));
    const second = await connect(url, {});
    testMatch.same(await second.request('late.eager', 'f'), { data: 'eager f' });
    testMatch.same(told('observed'), all);
    // Each of them once, whatever was loaded or used since.
    testMatch.same(told('declared'), all);
    testMatch.same(
      lines.filter((l) => l.error?.code === 'leyyo.core.hub.endpoints.early'),
      [],
    );
    first.close();
    second.close();
    await Promise.all([first.closed, second.closed]);
  });
});
