import { packageGuard } from '@leyyo/core';

// Imported first by the entry point, so a second copy fails before any of its code runs.
packageGuard.register('@leyyo/websocket-live', import.meta.url);
