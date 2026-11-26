import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/websocket-live', () => import('@leyyo/websocket-live'));
