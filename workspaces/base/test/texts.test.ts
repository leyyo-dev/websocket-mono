import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BaseError } from '@leyyo/core';
import * as websocket from '@leyyo/websocket';

describe('[3.1] texts', () => {
  it('[3.1.1] every exported error class has its en text', () => {
    const texts = JSON.parse(
      readFileSync(new URL('../src/assets/i18n/en.json', import.meta.url), 'utf8'),
    ) as Record<string, Record<string, string>>;
    const errors = Object.values(websocket)
      .filter((value) => typeof value === 'function' && value.prototype instanceof BaseError)
      .map((value) => (value as { name: string }).name);
    expect(errors.length).toBeGreaterThan(0);
    expect(Object.keys(texts['leyyo.websocket.error'] ?? {}).sort()).toEqual(errors.sort());
  });
});
