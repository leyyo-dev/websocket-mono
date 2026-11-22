import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';

describe('package', () => {
  test('[websocket-t52] loads', async () => {
    assert.notEqual(await import('@leyyo/websocket'), undefined);
  });
});
