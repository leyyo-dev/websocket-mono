import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/websocket-testing', () => import('@leyyo/websocket-testing'));
