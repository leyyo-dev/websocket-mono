import { describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { developerWarnings } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import type { WsPlugHost } from '@leyyo/websocket';
import { LiveEvents, type WsLiveTopic } from '../src/live-events.ts';

const permission = { action: 'list', resource: 'app.User' };

/** What `events` of a topic deliver (the rooms), and the keys warned of. */
function heard(
  topic: Omit<WsLiveTopic, 'permission'>,
  events: readonly { readonly isolation?: Record<string, unknown> }[],
): { rooms: string[]; warnings: string[] } {
  const warn = vi.spyOn(developerWarnings, 'warn').mockClear();
  const live = new LiveEvents({ topics: { 'user.record-updated': { permission, ...topic } } });
  const rooms: string[] = [];
  const host: WsPlugHost = {
    deliver: (room: string) => {
      rooms.push(room);
    },
  } as unknown as WsPlugHost;
  live.mount(host);
  onTestFinished(() => {
    live.close();
    warn.mockRestore();
  });
  events.forEach((event, index) => {
    live.hear('user.record-updated', { id: `u${String(index)}`, revision: 1, ...event });
  });
  return { rooms, warnings: warn.mock.calls.map((c) => c[0]) };
}

const KEY = 'leyyo.websocket.live.isolation.undeclared';

describe('an event whose isolation its topic does not declare', () => {
  test('[websocket-t250] is dropped, warned of once: it would reach every tenant', () => {
    const { rooms, warnings } = heard({}, [
      { isolation: { tenant: 't1' } },
      { isolation: { tenant: 't2' } },
      // Of a global record: nothing to leak.
      {},
      { isolation: {} },
    ]);
    assert.equal(rooms.length, 2);
    testMatch.same(warnings, [KEY]);
  });

  test('[websocket-t251] is sent when the topic says isolation: [], and with a warning when the topic declares some of its names', () => {
    const all = heard({ isolation: [] }, [{ isolation: { tenant: 't1' } }]);
    testMatch.same([all.rooms.length, all.warnings], [1, []]);
    const some = heard({ isolation: ['tenant'] }, [{ isolation: { tenant: 't1', shop: 's1' } }]);
    testMatch.same([some.rooms.length, some.warnings], [1, [KEY]]);
    const declared = heard({ isolation: ['tenant'] }, [{ isolation: { tenant: 't1' } }]);
    testMatch.same([declared.rooms.length, declared.warnings], [1, []]);
  });
});
