import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';

describe('[1.1] package', () => {
  test('[1.1.1] loads', async () => {
    assert.notEqual(await import('@leyyo/websocket'), undefined);
  });
});
