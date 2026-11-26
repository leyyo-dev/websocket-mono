import { describe, expectTypeOf, test } from 'vitest';
import type {
  LiveEvent,
  LiveHttpMethod,
  LiveHttpRequest,
  LiveHttpResponse,
  LiveMessageType,
  LiveRecordEvent,
  LiveSubscribe,
} from '@leyyo/websocket-types';

describe('live shapes', () => {
  test('[websocket-t122] the reserved types, the call, the subscription and the event have their shapes', () => {
    expectTypeOf<LiveMessageType>().toEqualTypeOf<
      'http' | 'subscribe' | 'unsubscribe' | 'resync'
    >();
    expectTypeOf<LiveRecordEvent>().toEqualTypeOf<
      'record-created' | 'record-updated' | 'record-trashed' | 'record-recovered' | 'record-removed'
    >();
    expectTypeOf<LiveHttpRequest['method']>().toEqualTypeOf<LiveHttpMethod>();
    expectTypeOf<LiveHttpResponse>().toEqualTypeOf<{
      status: number;
      headers: Record<string, string | string[]>;
      body: unknown;
    }>();
    expectTypeOf<LiveSubscribe['since']>().toEqualTypeOf<
      string | Record<string, string> | undefined
    >();
    expectTypeOf<LiveEvent<'user.record-updated'>>().toEqualTypeOf<{
      type: 'user.record-updated';
      data: { id: string; revision: number };
      position: string;
    }>();
  });
});
