import { readFileSync } from 'node:fs';
import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { BaseError } from '@leyyo/core';
import * as live from '@leyyo/websocket-live';

describe('texts', () => {
  test('[websocket-t123] every exported error class has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const errors = Object.values(live)
      .filter((value) => typeof value === 'function' && value.prototype instanceof BaseError)
      .map((value) => (value as { name: string }).name);
    assert.ok(errors.length > 0);
    testMatch.same(Object.keys(texts['leyyo.websocket.live.error'] ?? {}).sort(), errors.sort());
  });
});
