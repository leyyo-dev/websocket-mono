import { describe, expect, it, vi } from 'vitest';
import { packageGuard, type DeveloperError } from '@leyyo/core';
import '@leyyo/websocket-pubsub';

describe('[1.1] one copy per process', () => {
  it('[1.1.1] the key is set on globalThis under the shared symbol', () => {
    expect(
      (globalThis as Record<symbol, unknown>)[Symbol.for('@leyyo/websocket-pubsub/registry')],
    ).toBe(true);
    expect(packageGuard.has('@leyyo/websocket-pubsub')).toBe(true);
  });

  it('[1.1.2] importing the package again throws a duplicate-package error with its name', async () => {
    vi.resetModules();
    for (const name of ['@leyyo/core', '@leyyo/server', '@leyyo/websocket', '@leyyo/pubsub']) {
      packageGuard.$testReset(name);
    }
    const error = await import('@leyyo/websocket-pubsub').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect((error as DeveloperError).code).toBe('leyyo.core.package.duplicate');
    expect((error as DeveloperError).params['packageName']).toBe('@leyyo/websocket-pubsub');
  });
});
