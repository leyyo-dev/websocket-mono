import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/websocket-pubsub', () => import('@leyyo/websocket-pubsub'));
